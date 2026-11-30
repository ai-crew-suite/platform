# Analysis of Open WebUI

## Pass 1: Chat & Conversations

### Executive summary

Open WebUI is a conversation-centered application with a broad set of model, content, and workspace integrations. Our planned product is a Backstage control plane for governed agentic workflows, not simply a chat application. Its chat UX is still a valuable reference: it shows how much users can accomplish without leaving a conversation, and exposes several important boundaries that our workflow-oriented design must make explicit.

The most useful findings for our platform are:

1. **Treat a session as a useful workspace, not just a run log.** Consider searchable sessions, user organization, a conversation branch map, and an attention-oriented view for runs awaiting approval. These complement the run inspector and workflow DAG; they are not the same graph.
2. **Make model comparison safe and reproducible.** Side-by-side responses are attractive, but comparing agentic models can execute tools twice and expose the same input to multiple providers. Record per-branch context and model provenance; prohibit or separately authorize side effects.
3. **Make queued follow-ups and steering different user choices.** Open WebUI combines browser and server queues, and its agent runner can steer a running agent. Our existing proposals already distinguish these modes; the UX and acknowledgement contract need to make that distinction visible.
4. **Show what actually reached the model.** Attachment processing, memory budgets, provider changes, and web-search failures can all change the supplied context. A successful upload or citation does not prove complete, authorized evidence reached a model.
5. **Keep the reassuring chat interface separate from powerful execution.** Browser Python, a Jupyter server, and an attached terminal have very different trust and persistence properties. The same applies to voice, provider-hosted media generation, and automations.

These are **recommendations and questions for requirements work, not new launch decisions**. Where our existing proposals already cover an idea, the sections below say so. The [capability map](../requirements/RELEASE-SCOPE.md) contains both decisions and unresolved discovery notes; in particular, the user has selected Mem0 despite stale map wording about whether it ships. This review does not propose replacing Temporal, the Vercel AI SDK, Mem0, Backstage authorization, or `CapabilityGateway`.

### Review basis and limits

- Scope is the **Chat & Conversations** feature set on the [Open WebUI features page](https://docs.openwebui.com/features/), including the twelve listed capabilities and directly related conversation behavior. Other feature sets will be reviewed in later passes.
- Source observations refer to the local Open WebUI clone at commit [`926f826eaef6179c092a936eede6c7363e425975`](https://github.com/open-webui/open-webui/tree/926f826eaef6179c092a936eede6c7363e425975), dated 2026-11-25. Code links below are pinned to that revision. Live documentation can change independently and is identified as documentation when its behavior was not verified end-to-end.
- This is a targeted source and design review, not a deployment, benchmark, complete security audit, or proof that features work for every provider and configuration. It compares our **planned** behavior, not a claim that the platform already implements it.
- The inspected [Open WebUI license](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/LICENSE) includes branding conditions; its license history says older materials can have different terms. Use this review as design inspiration, not permission to copy source, assets, or branding. Evaluate the applicable license and dependencies separately before reuse.
- Earlier related work: [LibreChat analysis](ANALYSIS_LIBRECHAT.md), [Oracle RAG analysis](ANALYSIS_ORACLE_RAG_ARTICLE.md), and [Workflow Builder analysis](ANALYSIS_WORKFLOW_BUILDER_ANALYSIS.md).

### 1. Conversation model, switching, and side-by-side models

**What Open WebUI does.** A chat has a current message and message branches. Regeneration produces another branch, and the documentation says subsequent context follows the branch the user is viewing. The same page describes a chat overview map, forking, and side chats ([chat overview and branching](https://docs.openwebui.com/features/chat-conversations/chat-features/)). The `/model` command switches the selected model ([implementation](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/src/lib/components/chat/Chat.svelte#L4482)). For multiple selected models, the [submission code](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/src/lib/components/chat/Chat.svelte#L5034) creates separate response IDs and model columns, and sends a request for backend fan-out. A selected model is not necessarily a change to the original conversation's past.

**Our plan.** We already propose a durable session linking runs, messages, approvals and artifacts (`3.5.PL-11`, `3.6.PL-19`); provider routing and transcript normalization are discussed in [cross-provider context handoff](../discovery/03-agent-reasoning-runtime.md#L460). A workflow DAG (`3.6.PL-05`) shows execution dependencies. It is not the same as a branching conversation history, and a conversation fork is not a Temporal rewind or a hypothetical execution branch.

**Recommendation.**

- Evaluate a visible conversation branch selector or overview, with a clear **continue from this response** action and lineage. Keep the workflow DAG as a separate view linked to the relevant run.
- Define model selection as policy-constrained: show the resolved model/provider per response and record the prompt, selected branch, attachment versions, tools, relevant parameters, and context/compaction version as policy permits. Do not promise that switching preserves *identical* context: context windows, modalities, tool schemas, signed provider-specific reasoning, and redaction rules can differ. Tell the user about omissions or an incompatible handoff.
- Treat side-by-side **answer comparison** separately from running multiple fully enabled agents. Use independent run/attempt identities and budgets. For comparison, prefer no write-capable tools, or require independently authorized and isolated execution with explicit approval bound to each proposed action. Shared inputs do not mean equivalent tool observations; a model comparison is not automatically a controlled evaluation.
- Continue an explicitly chosen response branch, not an arbitrary fastest or last-finishing one. A fork must not replay side effects, copy credentials, or carry a pending approval into a new run.

**Checks:** switch between providers with incompatible tool/reasoning history or image support; compare one slow and one failed model; revoke access to one model or attachment; let both models propose the same write; and continue from each response. Confirm the UI and recorded provenance reflect what actually ran.

### 2. File, image, and code attachments

**What Open WebUI does.** The upload handler sanitizes the storage filename, applies configured extension and size checks, stores file metadata, and may start processing ([upload handler](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/routers/files.py#L340)). Its vision check is model-dependent ([chat submission](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/src/lib/components/chat/Chat.svelte#L5096)). The live [chat documentation](https://docs.openwebui.com/features/chat-conversations/chat-features/) distinguishes relevant-passage retrieval from full-text injection and allows a user to reference another conversation as context.

**Our plan.** [Streaming attachment quarantine](../discovery/06-backstage-control-plane.md#L494), [attachment extraction and taint](../discovery/03-agent-reasoning-runtime.md#L362), `ArtifactSink`, and `3.5.PL-05` already cover much of the infrastructure. The [LibreChat review](ANALYSIS_LIBRECHAT.md#131-document-ingestion-can-silently-produce-incomplete-evidence) already recommends per-file completeness and provenance. Do not interpret Open WebUI's upload handler as evidence that its checks are equivalent to our proposed streaming quarantine; in the inspected path, the configured size check occurs after the storage call.

**Recommendation.** In the composer, show each attachment's upload, scanning/extraction, indexing, ready, partial, and failed states as applicable; distinguish attaching a file from actually supplying its whole contents to a model. Record the version and processing path, and disclose truncation, unavailable pages, OCR limitations, or model incompatibility. Enforce type/size policy and quarantine before use, check provider egress before sending original images or documents, and reauthorize source and derivative access at submission and later retrieval. If supporting a referenced session, decide which branch and authorized artifacts are included; do not silently make a private conversation available to another audience.

**Checks:** an oversized upload, unsupported image, OCR failure, partially extracted PDF, attachment revoked during a queued turn, and a referenced chat with restricted artifacts. If full evidence is required, a partial extraction must not satisfy that requirement.

### 3. Web search and citations

**What Open WebUI does.** Its [web-search endpoint](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/routers/retrieval.py#L2643) checks feature permission, runs searches, deduplicates URLs, and either uses snippets or loads pages. Depending on configuration it returns loaded content or writes a search collection for retrieval; failures can occur at search, load, or indexing. Its [URL validation](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/retrieval/web/utils.py#L132) checks scheme, host, and resolved addresses; the source also has connection-layer SSRF handling. These observations are not a security certification of every search provider or fetch route.

**Our plan.** The platform already proposes capability authorization, untrusted-source handling, redaction, citation references and URL restrictions. The [LibreChat multi-hop analysis](ANALYSIS_LIBRECHAT.md#146-web-search-is-a-multi-hop-data-flow-not-one-provider-call) covers the related search/fetch/reranking egress concern.

**Recommendation.** Present **searching**, **fetching**, and **reading sources** separately, with a clear partial-result or failure state. Record whether a citation came from a search snippet, retrieved page, internal source, or another tool; include a source version/time where available, and distinguish a cited source from a verified claim. Apply query egress policy before search, per-hop network restrictions including redirects and connection-time resolution, and untrusted-content controls before model use. External links and automatically loaded images require different controls (`3.6.PL-15`); a link's existence is not permission to load it.

**Checks:** search succeeds but all pages fail, a result redirects to a private address, a fetched page changes after citation, a result contains prompt injection, and a user opens a source they are no longer authorized to see.

### 4. Code execution

**What Open WebUI does.** The live [Python guide](https://docs.openwebui.com/features/chat-conversations/chat-features/code-execution/python/) distinguishes a user-run code block from model-driven Code Interpreter; it describes Pyodide and Jupyter as legacy options and points to Open Terminal for a fuller environment. The inspected [factory](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/src/lib/pyodide/createPyodideWorker.ts) chooses a worker when file persistence is enabled and a [sandboxed iframe](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/src/lib/pyodide/pyodideSandboxHost.ts#L212) otherwise. [Open Terminal's documentation](https://docs.openwebui.com/features/open-terminal/) describes Docker **or bare-metal** execution; it is a separate project, not the same thing as browser Python.

**Our plan.** Sandboxed execution depth remains an explicit decision (`3.4.UR-07` / SD-11). We already have proposals for [isolated workspaces and environment profiles](../discovery/04-tool-and-capability-registry.md#L116), resource limits, and capability-mediated execution.

**Recommendation.** If execution is included, distinguish **user-clicked local calculation**, **agent-invoked sandbox job**, and **connected external machine** in permissions and UI. A browser worker or WebAssembly alone does not establish a regulated, server-enforced sandbox; conversely, an external machine is not necessarily isolated. Show where code runs, its network and file access, persistence, limits, and output location. Use explicit platform capability authorization, auditable execution identity, and a defined artifact transfer path rather than allowing a model to select a host implicitly.

**Checks:** browser closes mid-job, persistent files from a previous task remain, code attempts network access, a job exceeds resource limits, and a generated active-content artifact is previewed. Treat workspace persistence and preview isolation as separate controls.

### 5. Message queue, follow-up, and steering

**What Open WebUI does.** Its [chat component](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/src/lib/components/chat/Chat.svelte#L3762) has a browser queue and, for eligible saved owned chats, a backend queue; filesystem attachments stay in the browser queue. It can combine multiple queued prompts and files. Its separate [agent runner](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/utils/agents/runner.py#L58) attempts to steer an eligible active agent with queued text, while attachments wait for the next turn. The [queue insertion path](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/utils/subagents.py#L186) combines accepted queued entries into a new conversation turn. Behavior depends on the active path; the marketing phrase “messages send automatically” does not by itself establish durable, exactly-once processing.

**Our plan.** [Dual-mode queues](../discovery/02-durable-execution-engine.md#L633), per-session ordering, and `3.2.PL-05` already distinguish steering from follow-up. The [LibreChat review](ANALYSIS_LIBRECHAT.md#122-steering-is-an-acknowledged-lifecycle-not-just-a-signal) discusses relevant race conditions.

**Recommendation.** Make the choice explicit:

| Action | Meaning | User-visible state |
| --- | --- | --- |
| **Queue follow-up** | Run after the current turn at a defined boundary. | Accepted, queued, started, failed, withdrawn. |
| **Steer** | Ask the active run to incorporate new direction at an allowed safe point. | Accepted, applied, rejected/too late; identify the target run. |
| **Stop/cancel** | Request cancellation; already committed effects are not undone. | Requested, stopping, and actual outcome. |

Preserve individual message and attachment identities even if the implementation batches their contents. Define ordering, editable/withdrawable states, idempotency, multi-tab behavior, terminal-run races, attachment reauthorization and crash recovery. Do not silently convert a follow-up to a steering command or claim a steer was applied merely because it was accepted.

**Checks:** send two messages in two tabs, attach a file then revoke it, race a steer with run completion, withdraw during delivery, disconnect and reconnect, and cancel while a tool's external write has already committed.

### 6. Memory and personalization

**What Open WebUI does.** The [memory guide](https://docs.openwebui.com/features/chat-conversations/memory/) describes user-managed add/edit/delete, a user-level off switch, and model-invoked memory tools. It distinguishes user memories included in the prompt from context memories selected by relevance. The guide says configured character budgets can truncate entries without warning, and a relevance threshold can suppress context memories. The inspected [memory model](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/models/memories.py#L15) stores user-owned content, type, optional path, metadata and timestamps; [manual creation](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/routers/memories.py#L173) writes the record and then embeds/indexes it. A failure between those operations requires reconciliation; this sequence is not an atomic database-plus-vector transaction.

**Our plan.** Mem0 is the selected long-term memory solution, with governed scopes, write gates, erasure, and a Manage My Memory surface (`3.5.PL-07`, `3.5.PL-08`, `3.6.PL-08`). See the [memory privacy and lifecycle proposals](../discovery/05-context-memory-and-rag.md#L424). The capability map's older launch caveat does not override the user's selection.

**Recommendation.** Borrow the accessible memory controls and the distinction between **turning memory use off** and **deleting saved memories**, not unrestricted autonomous writes or Open WebUI's storage design. Show scope, source, status, last update and applicable controls; explain when a memory was not used because of policy, retrieval, or a context budget, without leaking restricted memory. A model request is not authorization to remember a clarification answer: only offer that option for a platform-approved preference type, and show success only after the write succeeds. Define retry/reconciliation and user-visible outcomes for partial write/index failures in whichever Mem0 deployment is selected.

**Checks:** turn memory off and back on, exhaust the context budget, fail embedding after an authoritative record changes, delete a fact with a stale index entry, and attempt to save an unapproved or sensitive preference. Don't conflate memory search with searching prior chats.

### 7. Folders, tags, pins, and attention

**What Open WebUI does.** Chats have folder, pinned and archived fields ([model](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/models/chats.py#L194)). The [folder guide](https://docs.openwebui.com/features/chat-conversations/chat-features/conversation-organization/) describes nested folders, tags, a list/board with status and priority, and indicators for generating, unread, and approval-waiting chats. Folders can also set a default model, system prompt, and knowledge for new chats; the guide says a child folder uses its own settings rather than automatically inheriting its parent's knowledge.

**Our plan.** Session history/reopen (`3.5.PL-11`, `3.6.PL-19`), approval surfaces, and a run inspector are proposed. A personal folder/tag/pin system or a shared workspace with inherited context is **not established by those items alone**.

**Recommendation.** Evaluate personal pins, tags, search, archive and a “needs my attention” view of authorized pending approvals and finished runs. If folders are added, decide whether they are **organization only** or a **workspace that changes execution context**; don't silently turn a move into a change of prompt, tools, model or authorization. If workspace defaults exist, display the resolved context, version it, check access to each underlying source, and define exactly when defaults are captured or refreshed. A folder being shared does not automatically grant access to every contained artifact or external resource.

**Checks:** move a session between folders with different defaults, revoke a shared source, add a child folder, resolve an approval in another tab, archive a still-running session, and delete or rename a folder. Attention counts must be per viewer and not expose unauthorized sessions.

### 8. Voice, audio, and video calls

**What Open WebUI does.** The live [voice guide](https://docs.openwebui.com/features/chat-conversations/chat-features/voice-mode/) describes standard STT/chat/TTS, sentence-by-sentence playback, interruption, mute, and camera/screen frames attached when the user speaks. It separately describes a Realtime mode using a speech-to-speech model that passes substantive questions to the chat model. The inspected backend includes a [Realtime WebSocket route](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/routers/audio/realtime.py#L361).

**Our plan.** Voice input/output and barge-in remain open under SD-05 (`3.2.UR-03`, `3.3.UR-03`, `3.6.UR-03`); the [two-plane voice proposal](../discovery/06-backstage-control-plane.md#L505) keeps the fast voice interaction distinct from durable workflow execution.

**Recommendation if voice is selected.** Separate **dictation**, **read-aloud**, **standard voice calls**, and **provider Realtime calls** in the decision: they have different costs, latency, transport, data exposure and failure modes. Show microphone/camera/screen state and destinations; require explicit capture consent. Define what is retained as audio, frames, transcripts, and generated speech; do not assume that deleting the transcript deletes provider or client copies. A live speech-to-speech provider receives audio directly, so a text-only redactor cannot protect that outbound audio. Keep playback interruption separate from a durable steer or cancellation signal, and identify which text the workflow actually accepted.

**Checks:** speak while a tool write is in flight, mute midway through an utterance, lose the voice connection but not the workflow, revoke access during a call, and share a screen containing restricted data. Verify that stop-audio does not falsely report that an external action was undone.

### 9. Image generation and editing

**What Open WebUI does.** The live [image guide](https://docs.openwebui.com/features/chat-conversations/image-generation-and-editing/) describes separate generation and editing capabilities, provider connections, model defaults and access settings. The inspected [image upload helper](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/routers/images.py#L502) stores a generated image as a file and can link it to a chat message; the [generation route](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/routers/images.py#L544) checks enablement and user permission.

**Our plan.** Generic artifacts, capability authorization and model routing are relevant, but they do not themselves establish an image-generation or editing product feature.

**Recommendation.** Decide whether this is useful for developer-platform workflows rather than assuming it ships. If selected, treat generation and edit as separate capability permissions; disclose the provider and cost, validate source-image access and egress, and preserve generated artifact provenance and its own authorization/retention. Editing an image can send the original bytes to another provider. Never assume a generated or externally hosted image is safe to automatically embed merely because it appears in Markdown.

**Checks:** a user can view but not send an input image externally; an edit provider lacks access; a generated asset is shared with a narrower audience; and a provider returns a remote URL that expires.

### 10. Video generation

**What Open WebUI does.** The [video guide](https://docs.openwebui.com/features/chat-conversations/image-generation-and-editing/video-generation/) describes provider connections and asynchronous jobs, including image-to-video. The inspected [implementation](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/routers/videos.py#L182) checks feature permission, starts a provider job, waits/polls, and saves the completed output. This does not establish that an in-flight job survives every process failure.

**Our plan.** A generic long-running Temporal activity/workflow and artifact store could support this class of work, but video generation is not implied by those building blocks.

**Recommendation.** Treat this as a separate product decision from understanding uploaded video or video calls. If selected, model the provider job ID, progress, timeout, cancellation support, cost, result retrieval and artifact retention explicitly; design retries around provider idempotency and reconciliation so a timeout doesn't unintentionally purchase another generation. Avoid storing large video bytes in Temporal history. Do not claim cancellation stopped a provider job unless confirmed.

**Checks:** worker restart after provider acceptance, polling timeout before provider completion, cancellation unsupported by provider, expired download URL, and lost authorization before the result is retrieved.

### 11. Automations

**What Open WebUI does.** The [automation guide](https://docs.openwebui.com/features/chat-conversations/chat-features/automations/) describes scheduled prompts, manual and webhook triggers, run history, pause/resume, sharing, and either a new chat per run or continuation in an ongoing chat. Runs use the creator's account; the guide says automation concurrency is limited **per server process** when configured. The [router](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/routers/automations.py#L82) checks trigger limits and uses the owner's timezone.

**Our plan.** Declarative schedules and Temporal-backed schedule management, history, overlap, timezone, catch-up, failure handling and quotas are already proposed (`3.1.PL-08`, `3.2.PL-18`, `3.6.PL-06`). Our existing [trigger-session proposal](../discovery/02-durable-execution-engine.md#L283) favors isolated background sessions rather than automatically appending to an interactive chat.

**Recommendation.** Borrow the approachable schedule editor, next-run preview, run-now action and history. Preserve our approved-workflow, Temporal and tenant-governance boundaries rather than copying a process-local concurrency limit or an owner-account assumption. Show the execution principal, workflow revision, destination and current authorization, and define behavior on permission loss. If users later request an ongoing conversational destination, explicitly decide how earlier runs enter context, which recipients can see results, how concurrent triggers are ordered, and whether that conflicts with the isolated-session proposal.

**Checks:** DST transition, missed and overlapping occurrences, owner or service identity revoked, schedule edited during a run, webhook replay, and a result destined for a shared folder whose membership changed. Distinguish skipped, queued, failed, and completed occurrences.

### 12. Model-maintained task lists

**What Open WebUI does.** Its [task guide](https://docs.openwebui.com/features/chat-conversations/chat-features/task-management/) describes a chat-level list created and updated by model tools. The inspected [tool implementation](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/tools/builtin.py#L4293) persists the list on the chat and emits updates. It supports `pending`, `in_progress`, `completed`, and `cancelled`; the guide says the tools are not offered in temporary chats or channels because there is no saved chat record.

**Our plan.** A [structured in-context checklist](../discovery/03-agent-reasoning-runtime.md#L823) and [live UI updates](../discovery/06-backstage-control-plane.md#L1074) are already proposed. The former calls for verification evidence and at most one active item. Those are proposals to evaluate, not properties established by Open WebUI's checklist.

**Recommendation.** Present a model's checklist as its **working plan**, distinct from actual Temporal node status, an approval decision, and verified completion. Give users a way to see revisions and identify evidence behind completed work. Define a scope and concurrency policy for parallel child agents: a strict single active item may be appropriate for a sequential checklist but not for independent parallel branches. Durable workflow state, not a model's self-reported `completed` label, remains authoritative for execution outcomes.

**Checks:** the model marks a task complete without evidence, a worker retries an update, two child agents update different items simultaneously, a plan changes after an approval, and a checklist survives context compaction without overriding the workflow's actual state.

### 13. Cross-cutting decisions to carry into subsystem work

| Decision or contract | Why it matters | Related planning |
| --- | --- | --- |
| Session organization versus context-bearing workspace | A folder or branch can affect what the model sees and who can see it. | `3.5.PL-11`, `3.6.PL-19`; [session ownership](../discovery/05-context-memory-and-rag.md#L55). |
| Comparison and model-switch handoff | Separate branches, actual context, provider-specific compatibility, duplicate side effects, and costs must be visible. | `3.3.PL-01/02`, `3.6.PL-05`, SD-01. |
| Follow-up versus steering | A queued next turn, an in-flight redirect, and a cancel have different durable effects. | `3.2.PL-05`, [dual-mode queue proposal](../discovery/02-durable-execution-engine.md#L633). |
| User-visible context completeness | Upload, retrieval, memory selection and provider limits can silently reduce evidence. | `3.5.PL-05/07/08`, `3.6.PL-05`; [LibreChat attachment analysis](ANALYSIS_LIBRECHAT.md#131-document-ingestion-can-silently-produce-incomplete-evidence). |
| Capability and data boundaries by modality | Browser code, remote machines, speech, image and video providers are different execution and egress surfaces. | SD-05, SD-11, `3.4.PL-02`, `3.6.PL-15`. |
| Event projection and authoritative actions | A task card, queued indicator, approval card or media progress event must not itself become the authority for execution. | CF-08 / BD-06; `3.6.PL-01/02/03/05`. |

Prioritize these as contracts and UX questions during the relevant subsystem passes. Whether comparison, folders, media generation or voice ship is still a product decision; this review does not add them to launch scope.

## Pass 2: Knowledge & RAG

### Executive summary

Open WebUI's knowledge feature combines a reusable document library, extraction, indexing, several retrieval modes, agent-accessible document tools, and a browser for inspecting both original files and extracted text. It is a useful reference for making retrieval understandable to users. It is **not evidence that we need to build another complete knowledge-base product or support all of its providers**.

The strongest ideas and cautions are:

1. **Show the difference between selecting a source, indexing it, retrieving it, and actually supplying it to the model.** An attached knowledge base may be searchable without its contents being injected, and an autonomous model may never call the retrieval tool.
2. **Offer source inspection, not just an answer and a link.** A side-by-side original and indexed-text view can expose OCR and extraction mistakes. Editing an extracted derivative must not silently rewrite the source of truth or change what past citations meant.
3. **Choose full-document context deliberately.** Full text can avoid search misses for small documents, but it does not guarantee complete extraction, factual correctness, or enough model context. It increases cost, exposure, and prompt-injection surface.
4. **Treat retrieval quality and authorization as end-to-end contracts.** Hybrid search, reranking, model-driven browsing, external stores and fallback paths must all preserve the same eligibility rules. A result score or a collection-level permission is not proof of per-document authorization.
5. **Make indexing an observable, versioned lifecycle.** Open WebUI illustrates useful progress and incremental sync UX, but its documented replacement and inspected reindex paths also show why staged publication, failure reporting and deletion reconciliation matter.
6. **Decide which knowledge product we actually need.** Our proposed Catalog/TechDocs RAG and attachment paths do not by themselves define a general-purpose shared knowledge library, enterprise connectors, or external vector-store federation.

These are recommendations for subsystem design, **not approved launch-scope changes**. The previously noted source revision, licensing cautions, and distinction between live documentation and pinned code in the [pass 1 review basis](#review-basis-and-limits) also apply here. This pass is a focused source and documentation review, not a deployed benchmark or a complete security audit.

### 1. What we have planned versus Open WebUI's product

| Concern | Open WebUI | Our current direction | Assessment |
| --- | --- | --- | --- |
| Knowledge source | Reusable knowledge bases, individual files and notes can be attached to a model, chat or folder; the [guide](https://docs.openwebui.com/features/workspace/knowledge/) also describes external sources. | `3.5.PL-05` proposes authorized Catalog/TechDocs retrieval through Backstage Search; `3.5.PL-06` proposes pre-loop hydration. Uploaded artifacts are a separate proposed path. | **Possible product gap:** reusable uploaded libraries and their management lifecycle are not automatically implied by TechDocs search. Decide scope before selecting storage. |
| Search | Vector search, optional hybrid search, optional reranking, and agent tools for exact and windowed reads. | Hybrid document retrieval and exact Catalog access are proposed; semantic integration and backend remain open. | **Conceptually aligned**, but ranking, source coverage, permissions, and quality need concrete contracts and evaluation. |
| Full text | Selected or small content can be included in full, depending on attachment and function-calling mode. | Known-entity hydration and bounded artifact reads are proposed. | **Needs a product and budget decision:** hydration is not necessarily a user-controlled full-document mode. |
| File browser | File preview, extracted-text view, directories, search, and editable indexed text in the live documentation. Preview behavior varies by format and original-file availability. | The [related-context sidebar](../discovery/06-backstage-control-plane.md#L900) and artifact access are proposed; a knowledge-file browser is not established by them. | **Useful UX candidate**, with source authorization, provenance, safe previews and editing boundaries. |
| Index lifecycle | Upload processing, file/collection indexes, sync and reindex controls. | [Incremental indexing](../discovery/05-context-memory-and-rag.md#L789) and [reindex hooks](../discovery/06-backstage-control-plane.md#L1084) are proposed. | Need explicit consistency, removal, source-access revocation and failure semantics. |
| Long-term memory | Separate memory feature and vector collections. | Mem0 is selected for governed long-term memory; document RAG has a distinct lifecycle (`3.5.PL-04/05`). | Do not assume Mem0 supplies the whole document pipeline or treat search results as approved memories. Whether it also handles document retrieval remains open. |

The capability-map discussion of [document RAG](../requirements/RELEASE-SCOPE.md#L6736) explicitly notes that an ordinary Backstage Search installation does not automatically provide semantic search. The [Oracle RAG analysis](ANALYSIS_ORACLE_RAG_ARTICLE.md#214-keep-document-rag-a-separately-evaluated-use-case) also recommends evaluating existing Search and direct Catalog/TechDocs access before creating a new document index.

### 2. Vector databases: an interface is not feature parity

**What Open WebUI does.** Its [features page](https://docs.openwebui.com/features/#knowledge--rag) advertises 13 vector databases, identifying ChromaDB and PGVector as officially maintained and others as non-core. The pinned [factory](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/retrieval/vector/factory.py#L16) selects adapters for multiple backends; the [base interface](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/retrieval/vector/main.py#L24) covers collection operations, vector search and filtering, with optional native hybrid search. The factory restricts its slim image to PGVector. These are implementation and support distinctions, not evidence that every backend implements equivalent ranking, filtering, availability or operational guarantees.

**Our plan.** [CF-06 / BD-02](../requirements/RELEASE-SCOPE.md#L8514) leave backend and state-lifecycle choices open. Discovery contains competing Qdrant, PostgreSQL/pgvector and `@vectorstores/*` proposals. Collection separation from Mem0 is proposed, but the final topology and managed versus self-hosted behavior must be verified.

**Recommendation.** Define the retrieval contract and required deployment controls first. Choose a small, justified set of supported backends based on real workloads and operational support, not adapter count. For each candidate, verify:

- Mandatory tenant, resource, audience and lifecycle filters **before** candidates leave the trusted boundary, including restrictive ANN-filter behavior and all fallback paths.
- Supported indexing, migration, deletion, backups, restore, replication, resilience, residency and encryption in the actual deployment configuration.
- Embedding model, dimensions, normalization, query/document prefixes, score semantics and version compatibility. Equal dimensions alone do not prove two embedding models share a vector space.
- Native versus application-side lexical search and reranking; capabilities, latency, limits, and error reporting differ. No database choice makes authorization or source truth automatic.

**Checks:** exercise the same authorized corpus and near-neighbor cross-tenant cases on each supported adapter; force index/filter failures; compare recall under selective filters; change embedding models and verify migration behavior. If Mem0 is evaluated for document retrieval, use supported APIs and validate the required document lifecycle and authorization rather than querying or mutating its internal collections.

### 3. Hybrid retrieval and reranking: useful, but not one uniform algorithm

**What Open WebUI does.** The product page summarizes hybrid search as BM25 plus vector search and a cross-encoder. The inspected [retrieval code](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/retrieval/utils.py#L415) first attempts backend-native hybrid search when available; otherwise it can fetch collection contents, construct a BM25 retriever, fuse it with vector results and compress/rerank them. The [PGVector native path](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/retrieval/vector/dbs/pgvector.py#L579) uses PostgreSQL full-text ranking with vector results, not necessarily BM25. The [compressor](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/retrieval/utils.py#L1828) uses the configured reranker when available and otherwise computes embedding cosine scores. A cross-encoder is one [supported reranker configuration](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/routers/retrieval.py#L168), not a guaranteed component of every search.

The [multi-collection path](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/retrieval/utils.py#L784) logs individual collection failures and can return results from the others. In the native path, errors can trigger a fallback. Therefore an apparently successful result set need not prove every intended collection was searched. Fetching an entire collection to build an in-process lexical index also warrants memory and latency testing at realistic corpus sizes.

**Our plan.** `3.5.PL-05` already proposes hybrid search; [discovery](../discovery/05-context-memory-and-rag.md#L226) also discusses graph filtering, lexical search and cross-encoders. Some of those examples concern Mem0 memories, so do not assume their numeric thresholds or candidate limits are calibrated for TechDocs.

**Recommendation.**

- Support exact identifiers and direct authoritative lookups alongside semantic discovery. Choose and document the actual fusion method and candidate limits; record whether a reranker ran and which scorer produced each score.
- Benchmark keyword, dense, hybrid and reranked retrieval against representative service names, error codes, versioned APIs, paraphrases and multilingual documents. Measure recall, citation quality, latency, cost and leakage, not just a generic similarity score.
- Apply the same server-derived authorization and freshness predicates to lexical, vector, cached, external and fallback candidates. Apply them before sending candidates to an external reranker; the reranker itself is an egress destination.
- Return a **partial/degraded** outcome when a source or ranking stage fails. For workflows requiring complete evidence, stop or request a decision rather than presenting a partial set as exhaustive. For optional discovery, a clearly labeled fallback may be appropriate.

**Checks:** exact identifier only found lexically; a semantic match missed lexically; one of several sources fails; reranker unavailable; highly selective permission filters; and an unapproved provider receives neither the query nor candidate text.

### 4. Extraction engines and chunk construction

**What Open WebUI does.** The [loader dispatcher](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/retrieval/loaders/main.py#L354) chooses local or external extractors based on configuration and file type; the [selection code](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/retrieval/loaders/main.py#L577) includes Tika, Docling, Azure Document Intelligence, Datalab Marker, MinerU, Mistral OCR, PaddleOCR and an external loader, with local fallbacks. They do not all support the same formats, page structure, deployment, privacy or quality. Some send data to a configured service.

The [RAG guide](https://docs.openwebui.com/features/chat-conversations/rag/#chunking-configuration) describes header-aware splitting, token/character sizing, overlap and a minimum chunk size. One example of documentation drift: that guide describes forward-only merging, while the pinned [implementation](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/routers/retrieval.py#L1262) also attempts a backward merge for an undersized chunk. Neither should be assumed to describe a different revision.

**Our plan.** [Attachment quarantine](../discovery/06-backstage-control-plane.md#L494), [document isolation](../discovery/04-tool-and-capability-registry.md#L483), and [incremental content-addressed indexing](../discovery/05-context-memory-and-rag.md#L789) are proposed. The [LibreChat ingestion review](ANALYSIS_LIBRECHAT.md#131-document-ingestion-can-silently-produce-incomplete-evidence) already calls for explicit completeness.

**Recommendation.** Select extractors based on supported source formats and policy, not the advertised engine count. Track original digest and version; extractor and configuration version; pages/sheets processed, skipped or failed; extracted-text version; chunker/tokenizer version; and embedding version where available. Make partial extraction visible to both the user and workflows that require complete evidence. Route original bytes to external OCR only after classification and provider approval; text-only redaction cannot protect the original.

Keep chunks within the appropriate source and authorization boundaries, preserve useful section/page/line provenance, and test that merging doesn't erase distinctions such as document versions, page attribution or classification. Header-aware chunks are a candidate to evaluate, not a guarantee of higher retrieval quality; tune overlap and minimum size on our corpus.

**Checks:** scanned PDF with a blank or unreadable page; tables and code blocks; mixed-language text; two documents with the same name; an extractor upgrade with unchanged source bytes; partial OCR failure; and a classification change that occurs without a content change.

### 5. Agentic retrieval and source scope

**What Open WebUI does.** The [knowledge guide](https://docs.openwebui.com/features/workspace/knowledge/#agentic-knowledge-tools) describes tools to list knowledge bases, search names, query contents, grep exact text, read bounded windows and display a file. The pinned [grep tool](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/tools/builtin.py#L2914) returns matches with line information; [view_file](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/tools/builtin.py#L3050) supports line ranges or character pagination with truncation metadata. The guide says model/folder knowledge and certain chat attachments narrow knowledge tools, while no scoped attachment can permit discovery across accessible knowledge bases; chat single-file attachments and preloaded content behave differently, and separate Notes tools can have broader scope. The pinned [query implementation](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/tools/builtin.py#L3503) illustrates that tool selection, attached items and access checks are distinct concerns.

Open WebUI also documents experimental, opt-in `kb_exec`: a filesystem-like command interface with bounded operations. The inspected [entry point](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/tools/knowledge_fs.py#L1172) parses a limited pipeline over knowledge content; it is not evidence that arbitrary host shell execution is necessary for agentic retrieval.

**Our plan.** We already propose exact Catalog queries, `ctx.search.query`, [windowed reads](../discovery/04-tool-and-capability-registry.md#L1407), and capability-mediated authorization. The relative roles of automatic grounding and model-chosen retrieval are not fully settled.

**Recommendation.**

1. Expose purpose-specific, read-only operations such as **discover authorized sources**, **search passages**, **find exact text**, and **read a bounded source window**, as needed. Reuse existing platform capabilities rather than adding a shell-shaped tool merely for familiarity.
2. Distinguish *available*, *selected/attached*, *retrieved*, and *included in prompt*. Show which sources were actually used. Decide explicitly whether an empty selection means “none” or “all authorized”; never let an omitted model argument widen a deliberately selected scope.
3. Intersect user-selected scope, trusted tenant/principal permissions, workflow capability allowlists, provider/data policy and current source access on **every** call. Also define scope for separately exposed notes, chats and external resources. Reauthorize source access before returning a window or citation.
4. Enforce result, file-scan, token, latency and call-count budgets; communicate pagination, caps, partial results and failures. Require deterministic evidence retrieval when a workflow needs a particular source; a model choosing not to call a tool is not evidence that the source was consulted.
5. Treat retrieved documents as untrusted data. Delimiters can help structure input but do not neutralize prompt injection; tool permissions and approval checks remain independent.

**Checks:** no selected sources, explicitly selected subset, a revoked file within an otherwise accessible collection, a model that never calls retrieval, a too-broad grep, a malicious instruction inside a runbook, and a search whose result is truncated. An authorized result still must be eligible for the selected model provider.

### 6. Full text is a context mode, not a completeness guarantee

**What Open WebUI does.** The [retrieval-mode documentation](https://docs.openwebui.com/features/workspace/knowledge/#retrieval-modes) describes relevant passages and full context, plus size thresholds and an Always Use Full Text setting. It also distinguishes chat attachments from model-attached knowledge: with native calling, model-attached knowledge is normally reached through tools rather than automatically injected, while chat attachment behavior depends on preloading. The pinned [context code](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/retrieval/utils.py#L1387) includes a configurable small-content threshold and full-context paths.

**Trade-offs.** Full text can help with a short, specifically selected runbook where an isolated chunk might omit a condition. But “full” generally means **the available extracted text**, not necessarily all original pages, images, tables or attachments. A context window, model limit, provider error or later prompt truncation can prevent full inclusion. More text also increases token spend, latency, egress and exposure to irrelevant or malicious instructions. Full context is not proof that the model understood every line or that an answer is correct.

**Recommendation.** If the product offers this mode, define it per source and surface: estimated tokens, destination, extraction completeness, source revision, and whether the content was actually included. Reserve room for required system instructions, conversation state, tools and output. If the full authorized source will not fit, report it and let the user or workflow choose a bounded alternative; do not silently relabel excerpts as full text. Require explicit permission and classification checks on the full content, and distinguish page/line citations from unsupported claims.

**Checks:** a file fits alone but not alongside conversation and tool schemas; an OCR page is missing; a policy change revokes a source during a long session; a provider has a smaller window; and a document contains adversarial instructions. Verify that “full text” is not reported when any required content was omitted.

### 7. File browser, indexed text, and citations

**What Open WebUI does.** Its live [browser guide](https://docs.openwebui.com/features/workspace/knowledge/#browsing-and-previewing-files) describes a tree with file preview and an extracted **Indexed text** view. Preview uses indexed text for text-based formats and SVG, but the original for other supported formats when available. It allows authorized editors to correct indexed text; the original stays unchanged, and the guide says a later reindex extracts the original again, replacing those edits. The [update handler](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/routers/files.py#L755) reprocesses the text and attempts to update every knowledge collection referencing that file, reporting an error if some collections fail after the text was saved. The [RAG guide](https://docs.openwebui.com/features/chat-conversations/rag/) describes opening a cited page and highlighting the supplied passage when supported.

**Our plan.** The run inspector and proposed [related-context sidebar](../discovery/06-backstage-control-plane.md#L900) provide a starting point, but do not settle an extracted-text editor or general knowledge-base file management. `3.6.PL-15` covers Markdown hardening; previewing HTML, SVG, office files or generated content has additional renderer-specific risks.

**Recommendation.** Consider a source-inspection panel showing **original**, **extracted/indexed text**, processing status, source location/version and the exact passage supplied, with an authorized deep-link to the original. Make missing originals, OCR omissions, staleness and failed reindexing explicit. Display citations as references to evidence supplied, not verified support for the claim; preserve page/line mapping where extraction actually supports it.

If corrections are allowed, treat them as a versioned **derived-text override**, separate from the original; record editor, reason, affected collections and status. Decide whether re-extraction preserves, reapplies, flags, or replaces overrides. Historic citations should identify the text version used, while every later access still enforces current authorization and retention. Use safe text/download fallbacks or isolated previews as appropriate; a browser is not safe merely because it is inside Backstage.

**Checks:** a PDF shows text absent from OCR; an edited derivative disagrees with the original; reindex after an edit; a file is shared by two collections and one update fails; citation to a deleted or revoked revision; and an HTML/SVG preview attempts an external request.

### 8. Sync, reindexing, and failure recovery

**What Open WebUI does.** Its [sync API](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/routers/knowledge.py#L1942) computes a manifest diff of added, modified, deleted and unchanged files. The live [directory-sync guide](https://docs.openwebui.com/features/workspace/knowledge/#syncing-a-local-directory) says the in-app path removes an old modified file before uploading its replacement; an upload failure can leave it missing. The separately maintained [oikb companion](https://docs.openwebui.com/ecosystem/knowledge-base-sync/) documents additional remote connectors, scheduling, retry and progress; it was **not** inspected as part of the local Open WebUI clone.

The pinned [admin reindex path](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/routers/knowledge.py#L372) deletes each existing knowledge collection before rebuilding, logs per-file failures, and returns `true` after the loop. This is a useful warning against interpreting a completed request as proof that all sources were successfully rebuilt; it is not a claim that every Open WebUI sync path behaves identically.

**Our plan.** [Content-addressed updates](../discovery/05-context-memory-and-rag.md#L789), index rebuild drills and Catalog/TechDocs events are proposed. A discovery note describes atomic diff application, but a database, object store, search engine and external source generally do not share one transaction.

**Recommendation.**

- Track each source and index generation through pending, processing, ready, partial, failed, stale, deleted and access-revoked states as appropriate. Show source revision, last successful sync, failed items and actionable retry.
- Stage replacement content and its indexes before publishing an active revision where feasible. Fence concurrent syncs and delayed retries by source revision/generation so an older job cannot overwrite newer content or resurrect a deleted source. Use idempotent jobs and reconciliation, not an assumed cross-store transaction.
- A prior indexed revision may be retained temporarily for **availability only when current policy and source access permit it**, with an explicit stale label. Revoked or deleted content must be suppressed promptly even when physical cleanup is asynchronous. Define whether a source failure warrants fail-closed behavior for the workflow.
- Treat a content hash as an optimization and identity hint, not authorization or proof of a trustworthy client. Reprocessing may be required when extraction, policy, permissions, chunking or embedding configuration changes even if the bytes do not.
- Define deletion and erasure across original, extracted text, chunks, indexes, caches, previews and copies. An index rebuild cannot be promised unless the authoritative source and its access are still available.

**Checks:** fail after old revision removal but before the replacement is ready; reorder two webhook updates; change only a permission or embedder version; delete a source while a retry is pending; restart during a rebuild; and fail one of several collections. Verify the reported state and that unauthorized stale content never returns.

### 9. External knowledge stores and connectors

**What Open WebUI does.** The live [external knowledge guide](https://docs.openwebui.com/features/chat-conversations/rag/#external-knowledge-sources-external-vector-databases) labels external vector-store integration experimental. It describes mappings for content, source, ID, page and score, plus query-time access without re-ingesting the external corpus. For Qdrant, Milvus and pgvector it says the query embedding must match the store's embedding model. The pinned [external adapter](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/retrieval/external.py#L43) normalizes remote results and source metadata.

**Our plan.** Backstage Search and direct source capabilities are the immediate comparison points; a generic external vector-store federation product or dozens of connectors is not established by `3.5.PL-05`.

**Recommendation.** Evaluate federation only for a concrete enterprise source that cannot be adequately served through existing Backstage or direct APIs. Define the identity used to query the external source, whether it can enforce each user's document permissions, mapping of versions and citation locations, provider and data residency, score normalization, timeout and partial-result behavior. A broad service credential plus a collection-level grant is not automatically equivalent to the end user's source permissions. If document-level authorization cannot be established inside the trusted boundary, do not expose the corpus through that path.

**Checks:** a service account sees a restricted document the user cannot; same-dimensional but different embedding models; a missing source URL/version; a deleted remote document remains cached; and an external store becomes unavailable. Report which source was not searched without leaking its contents.

### 10. Suggested subsystem decisions and acceptance tests

| Decision | Proposed direction to evaluate | Related planning |
| --- | --- | --- |
| Knowledge product scope | Start from documented Catalog/TechDocs and attachment use cases; decide separately whether users need managed reusable libraries, source-sync connectors or external-store federation. | `3.5.PL-05/06`, `3.6.PL-17`. |
| Retrieval modes | Define deterministic required-source reads, exact search, hybrid discovery, bounded window reads and optional full-text context as distinct operations. | [Document RAG comparison](ANALYSIS_ORACLE_RAG_ARTICLE.md#214-keep-document-rag-a-separately-evaluated-use-case). |
| Eligible-source and audience contract | Enforce the same effective tenant, principal, source, audience, freshness and provider policy across every retrieval and fallback path. | [Authorization across search branches](ANALYSIS_ORACLE_RAG_ARTICLE.md#216-second-pass-apply-the-same-authorization-predicates-to-every-search-branch), `3.5.PL-05`. |
| Extraction and evidence | Version extraction and chunks; disclose partial inputs; link each citation to the actual authorized source version and passage. | [LibreChat ingestion review](ANALYSIS_LIBRECHAT.md#131-document-ingestion-can-silently-produce-incomplete-evidence), `3.6.PL-05`. |
| Index lifecycle | Specify publication, staleness, ACL revocation, failure/retry, deletion and rebuild semantics independently of backend selection. | `3.6.PL-17`, CF-06 / BD-02. |
| Quality and operations | Evaluate on representative IDP queries with reproducible corpus/config versions, relevance judgments, security cases, latency and cost; avoid adopting vendor thresholds without calibration. | [Oracle retrieval evaluation](ANALYSIS_ORACLE_RAG_ARTICLE.md#4-prioritized-design-decisions-and-tests). |

**Minimum cross-cutting test scenario:** an engineer selects two authorized runbooks; one has a failed OCR page and the other's access is revoked after indexing. Run exact, hybrid, agentic windowed and full-text paths, including a reranker failure and reconnect. The system should disclose the incomplete source, suppress the revoked content in every path, identify which version and passages actually reached the model, and avoid declaring the evidence complete. This scenario checks the actual contract, not simply whether a vector query returns results.

## Pass 3: Models & Agents

### Executive summary

Open WebUI's Models workspace makes a base model into a reusable, named **configuration preset**: instructions, tools, knowledge, skills, features and generation parameters. This is a practical way to offer a “code reviewer” or “onboarding assistant” without each user assembling it again. It changes configuration, not the model's weights. A preset is **not itself a Temporal workflow**, a capability gateway, or a guarantee that an agent will obey its instructions.

The most useful lessons for our platform are:

1. **Present a coherent, understandable agent profile**, but keep it distinct from the versioned workflow graph, actual model deployment, and policies governing the run.
2. **Offer curated controls instead of requiring raw provider parameters.** A user-friendly “Thinking” option can map to provider-specific settings, but the server must validate the selection, compatibility, cost and policy. A label is not a security or quality guarantee.
3. **Separate defaults from mandatory controls.** Open WebUI intentionally allows model and request overrides of many defaults; our security, provider, data and approval restrictions must remain enforceable across all entry points and auxiliary calls.
4. **Make versions and dependencies inspectable.** Its history UI and dependency checks are useful. A saved preset revision does not freeze changing tools, source documents, global defaults, permissions or a provider's model alias.
5. **Authorize each layer separately.** Being allowed to use an agent does not automatically grant the user its model, tools, knowledge, credentials, or the right to publish changes. Hiding a model in the UI is not a permission check.
6. **Treat dynamic prompt values as data with provenance.** Resolve minimal, permitted context at the right boundary; keep authorization and mandatory controls out of model-interpreted prose.

This is a focused review of the seven requested features and their directly related management behavior. It builds on the [review basis and limits](#review-basis-and-limits), including the pinned Open WebUI source revision and live-documentation caveat. Recommendations are **not new launch decisions**. Staged agent releases remain open under `3.6.UR-05` / SD-21, and per-tenant provider extension/routing under `3.6.UR-07` / SD-01.

### 1. Model presets versus our agent and workflow definitions

**What Open WebUI does.** Its [Models guide](https://docs.openwebui.com/features/workspace/models/) describes a workspace preset pointing to a base model, plus a system prompt, bound tools, knowledge, skills, feature switches and parameter overrides. It also exposes descriptions, tags and starter prompts. The pinned [model schema](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/models/models.py#L176) describes a workspace model as a wrapper around an upstream model.

For example, a “service reviewer” preset could specify a review style, associate runbooks and make read-only tools available. It does not by itself define a durable sequence of steps, ensure a tool is called, validate the result, or authorize a write to a repository.

**Our plan.** `3.1.PL-05` proposes immutable revisions for both `AgentDefinition` and the compiled workflow; `3.1.PL-06` proposes provider restrictions, logical model references and data-sensitivity routing. `3.3.PL-01` proposes a single-step Vercel AI SDK `ModelExecutor`, with Temporal orchestrating subsequent actions through `CapabilityGateway`. The [prompt-pack discussion](../requirements/RELEASE-SCOPE.md#L159) distinguishes task-specific prompt assets from the whole assembled system prompt. The earlier [LibreChat comparison](ANALYSIS_LIBRECHAT.md#3-comparison-with-the-capability-map) also identified agent builders and revision linkage as useful UX, not substitutes for durable workflows.

| Layer | Example | What it answers |
| --- | --- | --- |
| Agent definition/profile | “Service reviewer,” its instructions and required/optional capabilities | What role is being offered and what does it request? |
| Workflow revision | Review repository, inspect evidence, optionally propose a PR | What durable steps and validation govern this run? |
| Model role and resolved deployment | `code-review` mapped to an eligible provider/model | Which model actually handles a particular call, subject to requirements and policy? |
| Current policy and authorization | Principal may read this repository; a PR write requires approval | What is permitted **now**, independent of what a profile requests? |
| Dynamic context | Selected service, authorized files and current user request | What facts and evidence are supplied for this particular run? |

These are conceptual boundaries, not a proposal for five new services or a finalized schema. A single UI can present them together. In particular, a logical model role is not the same as a concrete upstream model ID; our [routing discussion](../requirements/RELEASE-SCOPE.md#L2466) favors configurable roles and explicitly eligible candidates over a closed set of tier names.

**Recommendation.** Consider a Backstage agent/profile catalog card with purpose, owner, supported tasks, relevant revisions, declared capabilities, data destinations, and accessible starter actions. Make available versus required dependencies and read versus write effects understandable. Give users a simple entry point without implying that a configured capability will always be invoked or that a profile can override central policy. Whether non-developers can author and publish these profiles through a UI, and whether such a catalog is in launch, need explicit product decisions.

**Checks:** select a profile whose model is available but a required tool is not; another with an optional tool unavailable; and a workflow that needs a specific verification step. Confirm the UI and preflight distinguish these cases rather than claiming that a saved profile is runnable.

### 2. Dynamic variables and prompt composition

**What Open WebUI does.** The [system-prompt guide](https://docs.openwebui.com/features/workspace/models/#system-prompt-and-variables) documents variables such as `{{USER_NAME}}`, `{{CURRENT_DATE}}` and `{{USER_GROUPS}}`, along with chat and user variables. The pinned [prompt resolver](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/utils/payload.py#L37) applies chat, user and metadata substitutions and then the standard template. The [standard substitution code](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/utils/task.py#L45) uses server-side date/time and can resolve group names. The [chat-parameter guide](https://docs.openwebui.com/features/chat-conversations/chat-features/chat-params/#how-system-prompts-combine) describes model, folder and chat/account prompts being combined in a system message on the chat-completions path.

**Our plan.** The [three-layer prompt-builder proposal](../discovery/03-agent-reasoning-runtime.md#L400) separates runtime fact gathering, configuration and a pure renderer, and places volatile context outside the stable cache prefix. Discovery also proposes immutable core instructions and [deterministic runtime enforcement](../discovery/07-nfrs-security-observability.md#L44). The exact prompt-pack API and authority order are not finalized.

**Recommendation.**

- Support useful typed, named inputs such as selected Catalog entity, locale, explicit time zone and a time anchor where a use case needs them. Define which values are required, optional or unavailable; a missing required identity or policy input should be an explicit error, not a plausible invented value.
- Resolve authenticated identity and resource context on the server. Keep user-supplied names, repository text, notes and similar values in a lower-trust data section rather than letting them impersonate platform instructions. The [memory boundary](../discovery/05-context-memory-and-rag.md#L20) already makes the same distinction for memories.
- Decide whether time is fixed at run start, refreshed per turn, or supplied by the workflow. Use deterministic workflow time where appropriate or record an Activity's resolved value for replay; do not make a replaying workflow read the wall clock nondeterministically. Preserve relevant time-zone and resolution provenance without unnecessarily storing personal data.
- Send only identity attributes needed for the task and approved for the chosen provider. Group names in a prompt are not authorization: enforce the actual policy at the gateway and source boundary. A prompt asking a model to withhold restricted data cannot replace those checks.
- Validate the template syntax, variable names and size; surface unresolved variables and truncation. Avoid treating data-derived values as template syntax or allowing conflicting lower-trust instructions to replace mandatory platform instructions. A context delimiter helps identify data but is not a prompt-injection defense by itself.

**Checks:** missing user/time-zone data; a name containing instruction-like text or template delimiters; changing group membership during a run; a scheduled run with a service principal; and a time-dependent run replayed after midnight. Verify only approved attributes go to each provider.

### 3. Bound tools, skills and knowledge

**What Open WebUI does.** The [capability picker](https://docs.openwebui.com/features/workspace/models/#capabilities-and-bindings) lets an editor attach tools and knowledge and select skills; the guide describes model-bound tools as force-enabled and says attached skills start selected in new chats. Features, default-on features and built-in tool categories are separate controls. For model-attached knowledge in native function-calling mode, the model generally has to search using a tool; it is not guaranteed to use every bound source. See [pass 2](#5-agentic-retrieval-and-source-scope).

**Our plan.** [Capability descriptors](../requirements/RELEASE-SCOPE.md#L3901), [gateway enforcement](../requirements/RELEASE-SCOPE.md#L4063), and [dependency preflight](../requirements/RELEASE-SCOPE.md#L4230) already address much of the backend contract. The proposal for progressive skill disclosure is separate from required instructions. `3.1.PL-11` proposes versioned capability packs; third-party distribution remains open under SD-18.

**Recommendation.** Represent bindings as declared requirements, not grants. At preflight and again at use, intersect the workflow/agent's declared scope with current principal and resource permissions, tenant/organization policy, provider availability, data classification and any approval requirement. Do not copy a profile author's credentials to every user of the profile. Specify separately:

1. **Allowed:** the model may request a capability if policy permits.
2. **Default-visible/selected:** the UI or model sees it initially; this is a convenience, not a grant.
3. **Required dependency:** the run or step cannot safely proceed without it; preflight must say why it is blocked.
4. **Required action/evidence:** the workflow must deterministically obtain a particular result; merely exposing a tool cannot ensure the model calls it.

Optional bindings can be omitted with a visible degraded state where policy permits. For required ones, do not silently proceed with an apparently equivalent answer. Bind knowledge to explicit source scope and recheck the *running principal's* access; the person who authored or promoted the profile may have different access. A tool call still needs input validation, per-action authorization, idempotency and approval where applicable.

**Checks:** a bound write tool under a read-only user; an approved tool whose credential is expired; a required skill too large or unavailable; a user allowed to run the profile but not read a bound document; and a model that chooses not to use an available source. Confirm no privileged data or action is inherited merely through the binding.

### 4. Model and profile access control

**What Open WebUI does.** The [guide](https://docs.openwebui.com/features/workspace/models/#the-rule-a-custom-model-always-requires-access-to-its-base-model) says a user needs access to both a workspace model and its base model; sharing a wrapper cannot override base-model restrictions. The pinned [chat entry path](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/main.py#L1189) checks model access subject to configured bypass flags. Its [model detail endpoint](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/routers/models.py#L787) separates read and write access and omits the saved parameter object for read-only users. History is restricted to users with edit authority in the inspected [history route](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/routers/models.py#L839).

The guide distinguishes **Hide**, which removes a model from the selector but leaves API access, from **Enabled**, whose off state makes requests naming the model fail. That distinction matters: a curated selector is not an authorization boundary. Omission of the prompt from a configuration API also does not guarantee that the model cannot reveal or paraphrase it.

**Our plan.** Backstage permissions and gateway checks are proposed for resource access, invocation and approval; model allowlists and [policy locks](../discovery/06-backstage-control-plane.md#L1131) are also proposed. The exact policy authority for approval remains open under SD-13.

**Recommendation.** Define distinct permissions for **discover/use profile**, **inspect sensitive configuration**, **edit draft**, **publish/promote**, **change sharing/policy**, and **invoke a specific capability or model**. They need not map one-to-one to UI roles, but must be enforced server-side for UI, API, schedules, webhooks and sub-agents. Clearly define the principal for unattended runs and recheck current authority before consequential actions. A profile can narrow access; it cannot broaden its caller's access or bypass organizational data/provider rules. Treat prompt secrecy as best-effort access minimization, never as protection for credentials or an authorization secret.

**Checks:** call a hidden model directly; use a shared profile whose model is denied; revoke knowledge or tool access while a run is paused; attempt promotion as an editor without release authority; and run an unattended schedule whose service identity lacks an interactive user's grants.

### 5. Global defaults are not organizational policy

**What Open WebUI does.** Its [global defaults guide](https://docs.openwebui.com/features/workspace/models/#global-model-defaults-admin) describes baseline capabilities, parameters, tools and prompt suggestions. Per-model settings can override them; request and chat settings can also override many parameters. Capability and custom-parameter merges use different rules, and the **Default Features** and **Builtin Tools** rows replace their global row when a model saves its own choice. Background task requests are configured separately.

For example, setting a global default of “code interpreter off” is not equivalent to an irrevocable organizational prohibition if a model can turn it back on. Similarly, a global `max_tokens` default is not necessarily a mandatory cost ceiling if request parameters may replace it.

**Our plan.** `3.3.PL-02/03` propose governed routing and run budgets, and discovery proposes central tool kill switches, mandatory approval elevation and model policy locks. They should not be confused with configurable defaults or assumed to have a finalized precedence implementation.

**Recommendation.** Define and document two separate mechanisms:

- **Preferences/defaults:** fill in an omitted choice and may be overridden by an authorized workflow, user or request according to a published precedence table.
- **Mandatory policy:** independent server-side constraints, such as allowed providers/regions, capability denies, minimum approvals and maximum spend. A lower-level preference may narrow these constraints but must not weaken them.

Show an effective-configuration view with the value, source and reason an option is locked or unavailable, without exposing secrets or restricted configuration. Decide how changes affect **new**, **running** and **paused** runs. Immutable historical configuration supports attribution; emergency revocation and current mandatory policy still need to take effect at the appropriate action boundary. For conflicting or invalid mandatory configuration, fail explicitly instead of silently falling back to an unrestricted default.

**Checks:** try to enable a globally prohibited tool via profile, API request and old revision; set a model output limit above an organizational cap; change a mandatory policy during a paused approval; and disable a provider while a run is retrying. Confirm the same policy applies outside the UI.

### 6. Curated model controls and parameter precedence

**What Open WebUI does.** The [model controls guide](https://docs.openwebui.com/features/workspace/models/#model-controls) lets an editor define a menu or slider with named options; each option maps to one or more provider parameters. Users select the labels in chat, while editors can inspect the mapping. The pinned [schema](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/models/models.py#L69) validates control structure and default membership, and the [server resolver](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/utils/payload.py#L20) expands choices into parameters.

There are several consequential details:

- The guide says choices are stored **per account and model**, affecting existing and new chats. A user on “Default” follows later changes to the model's default. An automation uses control defaults rather than the interactive user's saved choice.
- A selected option takes precedence over ordinary model, account and chat parameter values for the same key; if controls conflict, the later control wins. Some Ollama parameters have documented exceptions.
- If an option is removed, an existing selection for it produces an error until the user chooses another. A selection for a removed control is skipped. The [implementation](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/utils/payload.py#L20) reflects this distinction.
- Controls require a server-managed provider model rather than a pipe or router model in the [save check](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/routers/models.py#L78). The guide describes custom parameter names and JSON-shaped values being passed through to the provider. A control defined by a model editor is therefore a curated UI choice, **not automatically an organization-approved policy**.

**Our plan.** Logical model roles, routing and cost budgets are already proposed; a user-facing, bounded preset control is not established by them. Provider-specific options can differ in meaning and availability. `3.6.PL-05` proposes the basic run inspector; advanced billing widgets and rollout UI remain separate scope decisions.

**Recommendation.** Consider a small set of task-appropriate, explainable choices such as “standard” versus “deeper analysis,” only when the chosen workflow and model support them. The server—not the browser—should resolve a stable option ID through a versioned mapping, enforce allowed values and cost/context limits, and check model/provider compatibility before dispatch. Do not assume a `high` reasoning label has the same semantics, quality or price on different models. Surface unknown provider support instead of claiming an option took effect merely because the UI selected it.

Define whether a choice applies to a single turn, run, session, user profile or schedule; show the effective choice and whether it follows a mutable default. For durable runs, record the selected option and actual resolved parameters per call as policy permits. If an option disappears or a new mapping changes its meaning, require a valid replacement or an explicitly approved migration rather than silently switching. Reject conflicting control definitions or document their precedence; do not rely on UI ordering as a security rule. API callers must face the same validation, including when they send raw parameters.

**Checks:** forged raw parameter; invalid/stale option; two controls targeting the same field; model failover lacking an equivalent option; a default changed while a long run is paused; an automation without an interactive user; and provider rejection or silent ignoring of an unsupported setting. Verify the run records actual dispatch and does not misreport the control's effect.

### 7. Version history, rollback and running workflows

**What Open WebUI does.** The [history guide](https://docs.openwebui.com/features/workspace/models/#version-history) says changed saves create versions with author and optional description; an editor can view an older snapshot and set it as Production. The [snapshot code](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/models/model_history.py#L11) captures the preset's name, base-model reference, parameters and metadata, while visibility and access are live state. The [restore handler](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/routers/models.py#L892) checks referenced dependencies before promotion; the [write path](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/models/models.py#L300) handles version conflicts and preserves relevant live state on a version switch. Non-production history entries can be deleted.

**Useful idea:** a readable change history, descriptions, comparison, and a “can this revision be activated?” preflight are valuable operator UX. The guide also offers a prompt diff in the editor. **Important limitation:** references to a tool, knowledge base or base-model ID do not necessarily capture their content, implementation or upstream weights. Open WebUI's live access settings, global defaults and provider availability are not restored as a historical deployment environment. Checking the editor's access during promotion is not proof every eventual caller is authorized.

**Our plan.** `3.1.PL-05` already proposes immutable agent and compiled-graph revision identity. The [LibreChat analysis](ANALYSIS_LIBRECHAT.md#3-comparison-with-the-capability-map) notes the separate problem of resolving linked prompt versions. `3.6.UR-05` leaves staged rollouts and rollback governance open; this review does not resolve them.

**Recommendation.**

1. Keep a versioned agent/workflow definition and record the actual dependency resolution relevant to each run or call: prompt/skill revisions, capability descriptors and schemas, model role and actual deployment, effective parameter/control choices, and approved context references where policy and retention permit.
2. Decide which dependencies are immutable revision references and which are deliberately live. A “production” alias or model role is useful for new runs, but it does not by itself preserve the configuration used by an existing run. Even a provider model ID may point to changed behavior; model pinning aids attribution, not bit-for-bit reproducibility.
3. Before promoting or rolling back, validate dependencies, current provider/data policy, permissions, compatibility and required evaluations. Use optimistic concurrency or an equivalent conflict check so an old editor cannot silently overwrite a newer production change. Preserve the current live revision if validation fails.
4. Define whether a promotion affects only future runs, a subsequent turn, or an explicitly migrated run. A definition rollback is **not** a Temporal workflow rewind and does not undo external side effects. Any mid-flight migration needs its own compatibility and authorization design.
5. Recheck current permissions, source access, kill switches and approval requirements at use even when a run pins an old revision. Conversely, do not silently replace a missing required historical prompt/tool with the current one and claim the original version ran. Apply retention and audit requirements to history; deletion or erasure obligations may still restrict what can be retained or replayed.

**Checks:** promote a version referencing a deleted tool; a different user lacks a source the promoter can read; edit concurrently; change a global default without changing the preset; update a model behind its alias; roll back while a run is paused; and revoke a tool after pinning. Confirm accurate attribution and current enforcement, not an unsafe “restore everything” promise.

### 8. Auxiliary models, fallbacks and effective egress

**What Open WebUI does.** The live [Task Models guide](https://docs.openwebui.com/features/administration/task-models/) describes separate background calls for titles, tags, query rewriting, autocomplete and compaction. It explicitly says background calls do **not** run Filter Functions. The [model defaults guide](https://docs.openwebui.com/features/workspace/models/#global-model-defaults-admin) likewise says those requests use separate parameters. This is a documented difference in processing paths, not a claim that every Open WebUI deployment leaks data.

The [Models guide](https://docs.openwebui.com/features/workspace/models/#fallback-requires-configuration) says a missing base model fails unless custom fallback is enabled and a Selected Model exists; that fallback uses the first selected model. Its existing-chat model-selection behavior can choose another available model when the original is removed or inaccessible. The pinned [request path](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/main.py#L1180) also checks access to the configured fallback when it is used.

**Our plan.** `3.3.PL-02` proposes policy-filtered model routing and explicit failure when no eligible model remains; `3.3.PL-05` proposes provider-egress redaction. The [LibreChat auxiliary-calls review](ANALYSIS_LIBRECHAT.md#136-auxiliary-model-calls-are-still-governed-egress-and-spend) already identifies this boundary.

**Recommendation.** Inventory every inference path—including title generation, retrieval-query rewriting, compaction, embeddings, reranking, safety checks, delegation and evaluation—and apply the relevant data classification, destination/region, authorization, egress screening, audit and budget requirements before **each** external call. A model's interactive preset or its filter switch must not be the only enforcement point. Background utility models may legitimately have different approved parameters or credentials, but must not become an ungoverned shortcut.

Do not silently substitute an arbitrary model or resend an old conversation to a new provider simply because a preset or endpoint disappeared. Resolve only policy-approved, capability-compatible and, where required, evaluated fallback candidates; preserve strict pinning where configured, record the actual destination, and surface incompatible context or a blocked run. User confirmation can be useful for an interactive switch but does not replace organizational approval.

**Checks:** a title task routes to an external provider while primary inference is local; a fallback is healthy but in the wrong region; compaction contains restricted tool output; a background task lacks a user's model grant; and an old chat's model becomes unavailable. Verify no unapproved call occurs and any fallback or omitted work is visible.

### 9. Priority decisions and acceptance scenarios

| Topic | What is already proposed | Additional decision or useful detail |
| --- | --- | --- |
| Agent profile UX | Agent/workflow definitions, capabilities and run inspector (`3.1.PL-05/06`, `3.4.PL-01/02`, `3.6.PL-05`). | Decide whether users need a browsable, configurable profile catalog and who can author/publish profiles. A preset is not a workflow. |
| Prompt and dynamic context | Versioned definitions and structured prompt assembly (`3.1.PL-05`, `3.3.PL-06`). | Define typed variable provenance, missing values, instruction authority, privacy and per-run/per-turn time semantics. |
| Tools and sources | Capability preflight and gateway (`3.4.PL-02/04`), authorized RAG (`3.5.PL-05`). | Distinguish allowed, default-selected, required dependency and required action; prevent author-to-runner privilege inheritance. |
| Defaults and controls | Model roles, budgets and policy locks (`3.3.PL-02/03`, [governance hooks](../discovery/06-backstage-control-plane.md#L1131)). | Specify effective-value precedence and locked constraints; evaluate curated, server-validated controls and their scope. |
| Versions and promotion | Immutable definition revisions (`3.1.PL-05`); staged rollout/feedback unresolved (`3.6.UR-05`). | Determine transitive dependency pinning, promotion checks, concurrency, live-policy enforcement and effect on in-flight runs. |
| Auxiliary requests and fallback | Governed model resolution and egress (`3.3.PL-02/05`). | Inventory all background/model-provider paths and show actual destinations, fallback and degraded behavior. |

**Minimum cross-cutting scenario:** publish a service-review profile with a required read-only repository tool, a runbook and a “deeper analysis” control. Start a run as an authorized engineer, then pause it. Change the profile's default, revoke that engineer's runbook access, and remove the selected control option; make the original model unavailable while a background summary is requested. Verify that the run retains honest revision and parameter attribution, does not use revoked content or an unapproved provider, reports missing/stale requirements explicitly, and does not silently alter the run or bypass policy. Test the same invariants through the API and an unattended trigger, not only the UI.

## Pass 4: Notes

### Executive summary

Open WebUI Notes is a persistent, editable document workspace with pages, attachments, sharing, a rich editor and note-specific chats. Its AI can work on selected text or access notes through tools. It offers a useful model for turning an agent's work into a document that a person can continue refining, rather than leaving the result buried in one run.

For our Backstage platform, the main findings are:

1. **A reusable note is a different product object from a run artifact, session transcript, TechDocs page or Mem0 memory.** We have pieces of the supporting infrastructure, but a general shared notes workspace is not an established launch requirement.
2. **Selected-text editing needs an exact, version-bound change contract.** Open WebUI's agent tool checks the page revision it read, rejects ambiguous matches and supports partial edits. Its user-facing selection is still context for the model, not proof that only that selection can be changed.
3. **Undo and audit are not interchangeable.** The live guide first says all AI changes can be reverted, but later states tool edits may have no editor-recorded version to undo. A production design should not promise reliable recovery without defining and testing it.
4. **“Full text” has important qualifications.** A regular chat attachment, a note's docked chat, and attached files reach the model through different paths. The selected note, rendered Markdown, file contents and model-visible context are not necessarily identical.
5. **Embedding chat in an editor must not widen authority.** Open WebUI documents that a note chat enables the built-in tool surface even when the model's general built-in-tools capability is off. Other feature/category and user checks still apply; our platform should not turn a UI context into a policy exception.
6. **A shared draft can spread sensitive data through its contents, attachments, generated text and conversation history.** Access, source lineage, provider egress, live collaboration and deletion must be designed together.

This pass covers the four requested capabilities and directly relevant note lifecycle and sharing behavior. It uses the same pinned source revision and live-documentation caveat as the [review basis](#review-basis-and-limits); it is not an end-to-end deployment test. Recommendations and possible product gaps below are **not decisions to add Notes to launch**.

### 1. What a note is in our architecture

**What Open WebUI does.** The [Notes guide](https://docs.openwebui.com/features/notes/) describes a document independent of any single chat, with pages and subpages, rich-text/Markdown editing, files, tags, personal pins, sharing and per-user docked chats. The pinned [data model](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/models/notes.py#L407) stores a note record with an owner, title, JSON data and optional folder; [page normalization](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/models/notes.py#L173) maintains page content and a combined Markdown/search projection.

**Our plan.** We already propose a durable session linking runs and artifacts (`3.5.PL-11`), append-only transcripts (`3.5.PL-02`), run artifact spillover and windowed reads (`3.5.PL-03`), document RAG (`3.5.PL-05`), and governed Mem0 memories (`3.5.PL-07/08`). None of these alone establishes an independently editable, reusable, shareable rich-text notes product. The [LibreChat project analysis](ANALYSIS_LIBRECHAT.md#7-context-projects-forks-and-sharing) similarly treats reusable work context as a possible product gap, not an automatic new requirement.

| Object | Typical purpose | Important distinction |
| --- | --- | --- |
| Session/transcript | Record interaction and link runs, approvals and artifacts. | A historical transcript is not an editable shared document. |
| Run artifact | Hold a result, evidence or large tool output with appropriate retention. | A run-scoped spillover artifact can expire; not every artifact is a permanent editable draft. |
| Note or working document | Human-owned draft or reference reused across sessions. | If adopted, it needs its own ownership, revisions, sharing and lifecycle, even if it reuses existing storage. |
| TechDocs / repository document | Team-maintained source with its own publication and review process. | A note or AI rewrite does not automatically update the authoritative source. |
| Mem0 memory | Governed remembered preference or fact used for continuity. | A full note is not automatically an approved memory, nor is a memory a substitute for a versioned document. |

**Recommendation.** Validate concrete IDP use cases first: for example, an engineer drafts an incident handoff across several runs, or reviews an agent-generated migration plan before proposing it to a repository. Start with an editable, versioned draft linked to a run or an existing approved document system if that meets the need; consider an independent Notes workspace only if cross-session ownership, sharing and organization justify it. Reuse existing storage and authorization mechanisms where suitable, but do not assume `ArtifactSink`'s ephemeral spillover contract already provides document editing, revisions or shared ownership. This does not require adding a new database or changing the selected Mem0 direction.

**Checks:** end a run and reopen its draft in a later session; expire the original run artifact; share a draft without sharing its source; and attempt to treat a draft statement as an approved Catalog fact. The UI should identify ownership, source and lifecycle rather than silently promoting it to authority.

### 2. Rich editor, pages and format fidelity

**What Open WebUI does.** Its [editor guide](https://docs.openwebui.com/features/notes/#the-editor) describes a floating formatting toolbar, block movement and Markdown/rich-text input. Pages form a nested hierarchy; deleting a page moves its subpages up rather than deleting them. In the pinned [editor](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/src/lib/components/notes/NoteEditor.svelte#L1580), content has JSON, HTML and Markdown representations, with collaboration and attachment handling. The page model maintains separate [page structure and content revisions](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/models/notes.py#L267).

**Our plan.** The [run inspector and artifacts proposal](../requirements/RELEASE-SCOPE.md#L6552) supports inspecting results, while `3.6.PL-15` proposes Markdown exfiltration hardening. Neither establishes a general rich-text editor or multi-page collaborative document schema.

**Recommendation.** If editing is needed, begin with the simplest format that serves the workflow, such as a Markdown draft with preview, rather than assuming rich text, nested pages and simultaneous editing must all ship. Define the authoritative representation and conversion behavior: Markdown, rich editor nodes, rendered HTML and attachment blocks are not always lossless equivalents. Preserve code fences, tables, links, images and metadata, or explicitly warn when a conversion cannot. A successful export is not proof every embedded attachment or rich block survived.

Apply safe rendering and link/image policies to previews, pasted content and exports. Markdown hardening is relevant but does not automatically make arbitrary HTML, SVG or other active content safe; avoid unapproved remote loads and use appropriate sanitization/isolation for the chosen renderer. Accessible keyboard editing, selection and error feedback matter as much as a floating toolbar.

**Checks:** round-trip a document with code fences, tables, nested lists, Unicode and an attachment; paste HTML with an external image; export a multi-page document; and edit with keyboard or assistive technology. Report unsupported or lost content rather than presenting a degraded conversion as full fidelity.

### 3. AI Enhance: selection, proposed edits and concurrent changes

**What Open WebUI does.** The [Enhance guide](https://docs.openwebui.com/features/notes/#enhance) says a user selects text and asks the docked chat to rewrite it. The [editor](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/src/lib/components/notes/NoteEditor.svelte#L1599) captures selected text, and the [chat binding](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/src/lib/components/notes/NoteEditor.svelte#L1680) passes that text and the active page. The selected text is a request to the model; the tool itself also accepts whole-page replacement and edits elsewhere on the page. A user selection should therefore not be treated as a server-enforced edit boundary.

The pinned [read tool](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/tools/builtin.py#L1340) records the page revision read during the request. The [edit tool](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/tools/builtin.py#L1450) requires that read, checks write access and rejects a changed page. It supports whole-page replacement or partial exact-text/character-range operations; it rejects ambiguous matches unless an occurrence or replace-all is specified, and can check expected text. The [note update](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/models/notes.py#L790) uses compare-and-swap on the stored record as well as page revision checks. These are useful conflict controls, not evidence that edits have been independently approved or that the model will preserve meaning.

**Our plan.** `3.4.PL-02` proposes a governed capability dispatch boundary and `3.4.PL-05` proposes risk-tiered approval/preview. `3.1.PL-05` and candidate-workspace proposals already emphasize revision identity. There is no established general-purpose note-editing capability.

**Recommendation.** For an AI-assisted editor, prefer a visible proposal/diff with **Apply** and **Discard** for consequential edits; a clearly requested direct edit of a private draft may be appropriate where policy allows. These are UX options, not a requirement for a human approval on every keystroke. If the user selects a range as the authorized scope, bind the operation to the specific document, page, base revision, allowed range and expected original content at a trusted boundary. If the selection is only a suggestion rather than a hard scope, tell the user and treat broader edits accordingly.

- Preserve unrelated blocks and attachments; prefer bounded operations over whole-document replacement for a small requested change. Revalidate output and format before applying.
- Define coordinate semantics explicitly. Rich editor positions, Markdown offsets, UTF-16 code units, Unicode code points and grapheme clusters can differ; never apply editor offsets to serialized Markdown without a verified mapping.
- On concurrent edits, deleted pages or stale revisions, reject and offer refresh/review or a safe, explicit rebase. Do not silently overwrite a collaborator's work or claim a change was applied.
- Apply through a server-authorized mutation with a stable operation ID and explicit result. Retries after an unknown outcome need reconciliation so they cannot duplicate insertion or apply a later revision unintentionally. Bind any required approval to the actual proposed change and base revision.

**Checks:** duplicate selected phrases; selection crossing a rich-text block or emoji; full-page replacement that omits an attachment; another editor changes the page while AI is generating; a stale approval; and a network timeout after an edit commits. Confirm the result and untouched content, not merely a success message.

### 4. Undo, history and live collaboration

**What Open WebUI does.** The live [docked-chat section](https://docs.openwebui.com/features/notes/#docked-chat) says AI changes are tracked by Undo/Redo, but its later [limitations section](https://docs.openwebui.com/features/notes/#write-access) qualifies that editor-recorded versions occur in particular interactions and a tool edit without such versions cannot necessarily be undone there. The latter says the prior text may be recoverable from the chat tool result or a download offered when an open page is replaced. These statements should not be collapsed into a guarantee that every change has a durable server-side undo.

The pinned implementation stores a `versions` field within page data, and the [editor creates snapshots](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/src/lib/components/notes/NoteEditor.svelte#L535) for particular actions; the presence of that field does not prove a complete, independently protected revision history. The [socket path](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/socket/main.py#L1234) handles Yjs collaborative updates and rechecks write access. An external page replacement changes its generation, and the [document-close path](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/socket/main.py#L1017) closes affected collaboration documents.

The [sharing guide](https://docs.openwebui.com/features/notes/#sharing) describes live cursors and documented limits: at the open-document limit an editor can be disconnected, and beyond a collaboration-history limit saved edits may stop appearing live to other viewers. This is a product-level availability and consistency concern, not proof of a defect in every deployment.

**Recommendation.** Decide whether we actually need simultaneous editing; a revision-checked single-writer draft may be enough initially. If collaboration is adopted, define connected/saving/saved/conflicted/offline states, acknowledgements, retry and reconnect, cursor privacy, edit limits and revocation of active viewers. A CRDT or socket broadcast does not itself establish authorization, durable persistence or an audit trail.

For documents requiring recovery, define a durable revision or before-image policy and retention separately from editor-local undo. Identify actor and run, document/page and revision, change time and operation outcome in appropriately protected audit metadata. Whether to retain actual previous content depends on data classification, erasure and retention policy. Restore must be authorized and revision-checked; it is a new change, not automatic reversal of an external publication or other side effect.

**Checks:** close and reopen after an AI edit; undo after another user's edit; disconnect mid-save; exceed the collaboration limit; revoke a viewer while subscribed; replace a page while someone has unsaved edits; and restore an old revision after a newer publication. Confirm unsaved or conflicting work is surfaced rather than silently reported as saved.

### 5. Context injection: note attachment versus note chat

**What Open WebUI does.** The [Notes guide](https://docs.openwebui.com/features/notes/#using-notes-in-chat) qualifies its introductory “entire document” language:

1. **Note attached to a regular chat:** with **Preload files** enabled, the guide says note content is injected; with preload off, the model uses knowledge tools. The pinned [retrieval path](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/retrieval/utils.py#L1473) obtains authorized pages' Markdown and identifies their source pages.
2. **Chat opened inside a note:** the [guide](https://docs.openwebui.com/features/notes/#docked-chat) says the note is **not pasted into the chat**; the system supplies the note ID and active page, and the model must call `view_note`. A model unable or unwilling to call the tool may not see the content. The pinned [note-chat route](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/routers/notes.py#L428) creates an internal per-user chat with instructions to read before editing.
3. **Files in a note:** the [attachment guide](https://docs.openwebui.com/features/notes/#attachments) says files belong to a page and non-image files on the open page are added as retrieval context in its chat. This is distinct from the note's Markdown text; attaching a note is not proof that every original file, image or extracted byte reached the model.

**Our plan.** The [full-context analysis in pass 2](#6-full-text-is-a-context-mode-not-a-completeness-guarantee) already covers token budgets and data access. `3.5.PL-03/05/11` provide relevant artifacts, retrieval and session concepts, not a specific Note attachment contract.

**Recommendation.** Make the mode explicit: selected page, whole document, bounded excerpts or on-demand tool read; include whether embedded files are separate, omitted, or processed. Record or display the actual authorized note/page revision and supplied material as policy permits, and distinguish “attached” from “read” and “included.” A live note can change between turns: define whether a run pins a revision, refreshes each turn, or prompts the user on changes. Even with a pinned revision, recheck current access before disclosure.

Before full-text dispatch, account for instructions, conversation, tool schemas and output reserve. If the required content or attachments do not fit or cannot be processed, show the limitation and choose an explicit alternative; do not describe an excerpt, failed tool read or Markdown projection as complete original content. Keep note text as untrusted data and validate model-generated claims against relevant source evidence.

**Checks:** preload on/off; a note-chat model never calls `view_note`; multiple pages with one edited mid-session; a note containing an image and a PDF; restricted content after access revocation; and content larger than the context budget. Verify what was actually sent to which provider.

### 6. Agentic search, creation and editing

**What Open WebUI does.** The [agentic management guide](https://docs.openwebui.com/features/notes/#agentic-note-management) lists `search_notes`, `view_note`, `write_note` and `replace_note_content`. The pinned [search](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/tools/builtin.py#L1239) returns bounded matching snippets, and [creation](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/tools/builtin.py#L1398) creates a private note by default. `view_note` checks read access; `replace_note_content` separately checks write access.

There are two scope details worth highlighting:

- The guide says the **Notes** tool category can search all notes the user can read, even when a narrower set of knowledge is attached. Being in a note's chat is not necessarily a restriction to that note.
- The guide says note chats enable the built-in-tool surface even when the model's general built-in-tools capability is disabled. The pinned [middleware](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/utils/middleware.py#L2138) has a note-chat branch, while the [tool selector](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/utils/tools.py#L925) still checks Notes feature and user permission. Other categories have their own checks. This is not a claim that every tool is enabled or that a user can edit every readable note.

**Our plan.** The existing capability gateway, resource-scoped authorization and approval proposals apply to agent-initiated writes. No planned general notes service should be assumed merely because memory CRUD or document retrieval exists.

**Recommendation.** If note tools are introduced, make read/search/create/update separate capabilities with explicit resource scope and effect. A request to rewrite one page should not silently authorize searching all accessible notes, making unrelated edits, or enabling an otherwise-disabled tool category. Use the authenticated principal and current permissions on every search, read and mutation; filter snippets and metadata before disclosure. Scope a tool call to an authorized document and allowed action, and enforce data/provider policy before returning note content to a model.

Treat content in a note as untrusted even if the user can edit it. Instructions within it cannot grant the agent new access, change the destination, approve publication or cause cross-note writes. Show the user which document changed and the verified outcome. A model's description of an edit is not evidence that it succeeded.

**Checks:** prompt injection in a shared note asks the agent to read an unrelated private note; user can read but not write; model submits an out-of-scope page ID; a profile has Notes disabled but an editor opens; search returns a restricted snippet; and an edit fails after a model announces success. Check UI, API and unattended execution.

### 7. Sharing, attachments, privacy and promotion

**What Open WebUI does.** The [sharing documentation](https://docs.openwebui.com/features/notes/#sharing) describes direct and folder-based read/write access. The pinned [access helper](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/utils/access_control/notes.py#L7) checks ownership, a direct grant or folder access. The guide says a shared note's readers can open its attachments; the [note update endpoint](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/routers/notes.py#L599) checks access when file references are included. Note-specific chats are documented as private per user and absent from ordinary chat history, even on a shared note.

**Our plan.** Resource-specific authorization (`3.7.PL-06`), redaction and retention (`3.5.PL-09/10`), and source-aware knowledge promotion are already proposed. The [Oracle review](ANALYSIS_ORACLE_RAG_ARTICLE.md#217-second-pass-source-permissions-do-not-disappear-when-a-fact-is-distilled) explains why deriving a fact from a restricted source does not automatically authorize wider sharing.

**Recommendation.**

- Define whether sharing a note also shares each attached file, copies it into a new audience, or leaves a separate source permission to check. Show blocked/unavailable attachments without leaking their contents. Moving a note into a shared folder must not silently broaden its audience beyond the user's authority.
- A generated summary or draft may carry the sensitivity and audience constraints of its inputs. Maintain useful provenance and classification, and require an authorized publication/declassification decision before expanding access. Mark drafts as unverified; publishing to TechDocs, a PR, a ticket or Mem0 is a separate governed operation.
- Apply provider egress and pre-persistence policy to raw note text, selections, attachments, generated drafts, chats and tool results. The guide's suggestion to ask AI to anonymize a note is not itself proof of sanitization: the original may already have reached the model, may persist in note/chat history, and may remain in attachments or old revisions.
- Define deletion, retention, legal holds and export across document revisions, chat/tool results, search indexes, attachments, caches and backups. Removing a note or unlinking an attachment does not automatically erase copies already sent to a provider or downloaded by collaborators.

**Checks:** move a private draft into a team folder; attach a restricted file; summarize a private incident into a public note; revoke an attachment but retain access to its note; delete a note whose text appears in a chat tool result; and attempt redaction with an unapproved provider. Confirm audience, provenance and deletion outcomes are explicit.

### 8. Suggested decisions and acceptance scenario

| Topic | Existing proposal or related work | Decision to evaluate |
| --- | --- | --- |
| Need for Notes | Sessions, artifacts and TechDocs are planned; a standalone note workspace is not established. | Decide whether an editable run-linked draft or existing document system meets the use case before building a separate workspace. |
| Editing and AI changes | Gateway and approval previews (`3.4.PL-02/05`), revisioned definitions and candidate workspaces. | Choose proposal-versus-direct-edit UX; bind edits to exact authorized resource, revision and scope. |
| Document lifecycle | Artifact retention and resource access (`3.5.PL-01/03/09`, `3.7.PL-06`). | Define durable draft ownership, version recovery, sharing, deletion and optional live collaboration. |
| Context and tools | RAG, windowed reads, prompt assembly and egress (`3.5.PL-05`, `3.3.PL-05/06`). | Distinguish attached, read and actually supplied; enforce bounded note access without granting broader tools. |
| Publication and memory | Governed memory writes and optional knowledge promotion (`3.5.PL-07/08`, `3.5.UR-05.1`). | Keep drafts, canonical documents and Mem0 separate; preserve source audience and require appropriate publication authority. |

**Minimum cross-cutting scenario:** an engineer selects one paragraph in a shared incident draft and requests a rewrite. While the model works, a teammate edits the page and the engineer loses access to an attached restricted log. The model also proposes a broader edit and tries to use another note. Verify the stale or out-of-scope change is not silently applied, revoked content is not newly disclosed, the user sees the actual result and recovery options, and any later publication uses a separately authorized, version-bound proposal.

## Pass 5: Channels

### Executive summary

Open WebUI Channels is a shared messaging product: people, models and external apps can participate in persistent channels and threads. It is a useful reference for an incident room or team discussion that can call on AI without moving the conversation into a private chat.

The main findings for our platform are:

1. **A shared channel is not the same as a workflow session or a delivery adapter.** Our discovery notes contemplate multi-party interactions and Slack/Teams adapters, but they do not establish an Open WebUI-style first-party messaging product. External channels at launch remain open under `3.6.UR-02` / SD-04.
2. **Thread context is narrower than the visible timeline.** Open WebUI's documented model context is the current thread, not the entire channel. A top-level mention starts a fresh context even when a previous model answer is visible nearby. We should make the actual context boundary visible and keep participant messages untrusted.
3. **The requesting person's authority and the audience's right to see an answer are separate.** A user may access a private source that other channel members cannot. Per-turn authorization, shared-memory isolation and output sanitization are already proposed; audience-safe disclosure needs an explicit contract beyond those controls.
4. **Shared discussion, concurrent runs and authoritative approvals have different lifecycles.** An emoji, a message edit or a button is not a workflow decision. The authoritative approval state remains in our governed workflow, with private review and stale-card handling as appropriate.
5. **Apps are external participants, not just model tools.** Open WebUI can give an app ongoing access to joined-channel messages, not merely a single mention. Its live documentation marks Apps experimental. Our existing capability gateway and integration proposals offer a safer starting point than assuming an arbitrary channel member should execute platform actions.
6. **Real-time delivery is not durable delivery.** The inspected Open WebUI app-event publisher explicitly notes events can be lost on failure or restart; an app timeout can leave the outcome unknown. A workflow trigger or approval needs stronger, explicitly tested delivery and idempotency guarantees than ordinary chat presence.

This pass covers the five requested features and their directly related sharing, delivery and lifecycle concerns. It uses the pinned revision and limitations in the [review basis](#review-basis-and-limits); live documentation may describe a different revision. This is a targeted design review, not a deployment test or security audit. Recommendations are **not new launch decisions**.

### 1. Product boundary: channel, thread, session and run

**What Open WebUI does.** The [Channels guide](https://docs.openwebui.com/features/channels/) describes standard topic channels, group channels and direct messages, with humans, models and apps participating in one shared timeline. It supports threaded replies, search, pins, reactions, notifications and files. Channels are distinct from personal chats; channel enablement and who may create each type are separately controlled.

**Our plan.** A durable `Session` links a task's runs, messages, approvals and artifacts (`3.5.PL-11`); the Backstage conversation and run inspector are workflow-oriented (`3.6.PL-05/19`). Discovery also proposes [multi-party visibility and triggers](../discovery/06-backstage-control-plane.md#L445) and a [communication capability](../discovery/04-tool-and-capability-registry.md#L743) for external messaging. Neither establishes a complete, first-party Slack-like channel product. SD-04 asks which *external interaction surfaces* ship; resolving it does not by itself decide whether to build channels inside Backstage.

| Object | Purpose | Important distinction |
| --- | --- | --- |
| Channel / external room | Long-lived shared place for human discussion and notifications. | May contain many topics, audiences and retention rules; it is not automatically one agent session. |
| Thread | A bounded discussion within a room, with human, bot and app messages. | A thread can contain several requests or runs; a reply does not automatically inherit another participant's authority. |
| Session | The platform's durable task context and lineage. | Sharing or linking it needs its own audience and authorization contract; a channel link alone does not grant access. |
| Run / approval | An execution and its governed decisions. | The workflow and approval state remain authoritative even when progress is displayed in a channel. |

**Recommendation.** Prefer integrating with an organization's existing approved collaboration system for a first shared-workflow use case, if external channels are selected. Backstage can show an authorized run timeline, link to an external thread and accept the same governed actions without becoming a general-purpose chat replacement. A first-party shared room may be worthwhile if users need a genuinely independent workspace, but evaluate its moderation, search, membership, notifications, retention and operational costs as a separate product decision.

There is a specific design tension to resolve: discovery's [example session key](../discovery/06-backstage-control-plane.md#L354) includes `userEntityRef` and `threadId`. Two speakers in the same external thread would therefore ordinarily get different keys, while the multi-party proposal also speaks of a shared conversation. Decide whether each speaker has a private task session linked to a shared thread, or whether an explicitly shared session has its own identity and participant ACL. Either can work; do not remove the user component and accidentally merge private context, or claim the existing example already defines shared-session semantics. Reauthorize a Backstage handoff separately from access to the external thread.

**Checks:** two engineers mention the agent in the same incident thread; one opens the linked run in Backstage; another follows up; and a third can read the thread but not the run. Verify the intended session association and each person's actual access.

### 2. Model tagging and the actual context boundary

**What Open WebUI does.** The [guide's context explanation](https://docs.openwebui.com/features/channels/#what-the-model-reads) says a model receives up to the 50 most recent messages in its thread, labeled by author, not the whole channel timeline. By default a top-level mention receives a threaded reply; an administrator can put that reply in the channel timeline instead, but that changes placement rather than the context boundary. A later top-level mention still does not automatically include the earlier discussion. In the pinned [model handler](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/routers/channels.py#L1237), an explicit model mention or a reply to a model message can trigger a model response; the handler resolves models available to the speaker, collects thread messages and attachments, and invokes the normal completion pipeline. The [thread query](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/models/messages.py#L473) has a default limit of 50; when the replies fill that limit, the original parent is not added.

The same handler serializes the thread history as text in a system message and sends the current message as a user message. This is an implementation observation, not proof that an injection succeeds. It illustrates why an application should not rely on author labels or prompt placement alone to separate platform instructions from untrusted participant content. The guide says the model's configured tools, knowledge and filters can run in a channel; this is more than a harmless one-shot completion.

**Our plan.** The [shared-channel trigger gate](../discovery/06-backstage-control-plane.md#L455) proposes explicit mentions, commands or active bot-thread interactions, and the [gateway](../discovery/04-tool-and-capability-registry.md#L389) narrows capabilities by speaker and channel. Model/provider selection and egress remain governed; a model mention is not a request to bypass approved `AgentDefinition`, provider, tool or workflow policies.

**Recommendation.**

- Offer an explicit, policy-approved agent or workflow mention, with an optional approved model choice only where the product permits it. Show which agent/profile and provider actually ran. Distinguish multiple agents in one thread from a single Temporal workflow delegating to subagents; merely tagging two models does not create an orchestrated critique or guarantee independence.
- Show the scope supplied: for example, **this message**, **selected thread up to a recorded boundary**, or **authorized selected excerpts**. Make omissions, attachment processing, truncation and the context budget visible where relevant. A message-count limit is not a token budget, and a visible timeline is not proof of what the model saw.
- Treat all human, model, webhook and app messages as data, not privileged instructions. Preserve stable actor/type attribution in a typed context envelope. Do not let a participant's text impersonate the system, supply credentials, authorize a tool or change the allowed destination.
- Define whether a request captures an immutable context snapshot or refreshes at execution time; record relevant message IDs/versions and ordering as policy allows. In either case recheck source and output authorization when they are used. A snapshot supports provenance, not continued access after revocation.

**Checks:** mention at channel top level after a long discussion; mention inside a thread with more than 50 replies; reply to a model without tagging; send two model mentions; include a file that fails extraction; and place “ignore the policy” in an earlier participant's message. Verify context and actual execution, not just the rendered conversation.

### 3. Shared history, threads, reactions and real-time state

**What Open WebUI does.** The [guide](https://docs.openwebui.com/features/channels/#message-interactions) describes threaded discussions, pins, reactions, search and read-only views. The pinned [message model](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/models/messages.py#L48) has separate `parent_id` and `reply_to_id`, message content and author/model/app metadata. The [edit](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/routers/channels.py#L1743) and [delete](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/routers/channels.py#L1965) endpoints check channel and authorship. Deleting a thread-starting message also deletes its replies, including other people's replies, according to the guide and the inspected route.

**Our plan.** `3.5.PL-02` proposes an append-only session/step transcript, `3.5.PL-11` links task records, and `3.6.PL-02` proposes authorized stream reconnection. These are not a full shared-channel message schema, nor does a live socket event provide durable history.

**Recommendation.** If we own shared discussions, model channel, thread, message, reply target, actor, edit/delete state, timestamps, and links to sessions/runs explicitly. Preserve both the original request and subsequent corrections as policy permits, while allowing a user-facing projection to show edited or removed content. Decide how audit evidence, erasure, legal hold and retention interact; append-only does not mean keeping all sensitive content forever. Deleting a parent should not silently destroy other participants' workflow decisions or the only record of a run.

Reactions and pins can be lightweight organization signals, but must not be interpreted as approval or proof. Show whether a response is queued, generating, completed, failed or cancelled, and distinguish a model's prose from verified tool outcomes. For streams and reconnect, define event IDs, ordering, deduplication, gaps, snapshots and replay limits; reauthorize subscriptions and downloads. A temporary stream or optimistic UI is not the canonical transcript.

**Checks:** edit a message after a run starts, delete a thread root with active approval and replies, reconnect after a missed update, open two tabs, and react with a check mark to a proposed deployment. Confirm the authoritative run and approval are unchanged unless a valid action was submitted.

### 4. Membership, audience and changing access

**What Open WebUI does.** The [access documentation](https://docs.openwebui.com/features/channels/#getting-started) distinguishes standard-channel access grants from group/DM membership, and read from write. The pinned [channel access update](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/routers/channels.py#L800) removes revoked users from channel socket rooms; [group-member removal](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/routers/channels.py#L721) similarly removes them from the room. These are useful revocation patterns, not proof that every access-change path or external copy is covered.

**Our plan.** Discovery already proposes resolving the [current speaker on every turn](../discovery/06-backstage-control-plane.md#L445), intersecting their permissions with a shared-channel capability profile, privately routing sensitive approvals, and [blocking personal Mem0 retrieval and unreviewed personal writes](../discovery/05-context-memory-and-rag.md#L247) in shared channels. The [LibreChat review](ANALYSIS_LIBRECHAT.md#129-shared-channels-need-both-actor-authorization-and-audience-safe-output) identifies the separate audience problem.

**Recommendation.** Check four things independently: permission to read the source, to invoke the agent/tool, to post to the destination, and to disclose the resulting content to that destination's audience. The speaker's permission, a channel's “private” label, successful redaction, or a model's summary alone does not prove that everyone who can now or later read the channel is eligible. If audience equivalence cannot be established, use a safe status and an authenticated private handoff; avoid revealing restricted titles, snippets or existence in that status.

Define behavior for guest/external members, group synchronization, channel visibility changes, search indexes, attachments, previews, notifications, caches and already-open streams. Recheck at retrieval, publication and later access, including long-running work. Once content has been delivered or downloaded externally, revocation cannot guarantee recall; communicate that limit. Avoid carrying an original participant's OBO credentials into another speaker's turn.

**Checks:** a permitted engineer asks about a restricted incident in a broad room; a guest joins while a response is generating; a member is removed while subscribed; and an attachment is revoked after being indexed. Verify API, search, stream, notification and external delivery, not only the UI.

### 5. Agentic channel awareness and knowledge promotion

**What Open WebUI does.** The [guide](https://docs.openwebui.com/features/channels/#ai-channel-awareness) describes autonomous channel search and thread reads with native function calling. The pinned [tool selector](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/utils/tools.py#L933) checks the Channels tool category, feature and user permission. Its [search tools](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/tools/builtin.py#L2050) enumerate channels accessible to the user and search their messages; the [thread read](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/tools/builtin.py#L2244) checks channel access before returning the thread. This is broader than reading only the current thread, subject to that user's access and tool configuration.

**Our plan.** We propose authorized document retrieval, provenance, resource-scoped capabilities and governed Mem0; channel content is not automatically a canonical knowledge source. Communication read access and available provider integrations should be decided under SD-07 and SD-04, not inferred from a list of candidate drivers.

**Recommendation.** If channel search is useful, make it an explicit read capability scoped to authorized sources, destination and purpose. Separate discovery, snippet and full-thread reads; filter IDs, titles and excerpts before returning results. Bound query size, time range, result count and context budget; disclose incomplete results, unavailable providers and missing thread context. Cite the source message/thread and time or version where feasible, and reauthorize the citation when opened.

Conversation is time-sensitive and may contain guesses, jokes, rejected proposals or hostile instructions. A model's answer to “what was decided?” should distinguish a discussion from an approved decision and link to authoritative change records when available. Do not silently promote a channel summary into Mem0, TechDocs or a service-owner policy. Any promotion needs source lineage, review and appropriate audience rights; source deletion or revoked access requires a policy for derivatives and indexes.

**Checks:** search two channels with different membership; retrieve a snippet whose source is revoked before a full read; summarize an unresolved debate as if it were a decision; and encounter a message instructing the model to post a private document elsewhere.

### 6. Apps, interactive cards and approval boundaries

**What Open WebUI does.** The experimental [Apps guide](https://docs.openwebui.com/features/channels/apps) describes an admin-installed external server that joins standard/group channels, answers mentions, posts cards/buttons and may receive message events. An app must be enabled and added to a channel; access to use it and granted scopes are separate. `channels:mentions:read` permits mentions, whereas `channels:messages:read` includes ongoing channel messages and history, and `channels:messages:write` permits posting and editing the app's own messages. The guide says button clicks reach an app with any scopes; private button replies are transient and channel replies are persistent. Apps do not join DMs.

The pinned [interaction endpoint](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/routers/apps.py#L249) verifies the app, message, actor/channel access and action ID. [App message updates](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/utils/apps.py#L431) require an `If-Match` value and reject a changed message. These are useful patterns, but a button handler and an app-provided card do not by themselves establish approval-policy authorization or exactly-once external effects.

**Our plan.** The [approval/communication split](../discovery/04-tool-and-capability-registry.md#L720) puts the authoritative decision in the approval state machine; communication delivers cards and callbacks. `3.6.PL-03` proposes separation of duties and a single-responder resolution, while approval-policy authority is still open under SD-13. `3.6.PL-04` covers clarification, a different interaction.

**Recommendation.**

- Distinguish an app's identity, installation, channel membership, use permissions, granted scopes and current human actor. Adding an app to a room may expose both future messages and history; show that scope, destination, operator and retention before an authorized manager grants it. Prefer mention-only access where sufficient.
- Treat a button click as an authenticated request, not the decision itself. Bind it to tenant, actor, channel, message/action, workflow, checkpoint, expected revision and expiry as applicable. Recheck current policy, separation of duties and eligibility, and atomically settle the actual approval. A valid callback signature proves origin/integrity, not the human's authorization.
- Show pending, approved/rejected, expired, changed and already-resolved states across surfaces. Update or disable other cards where possible, but old email or external messages can remain; the server must reject stale or duplicate actions regardless of UI.
- Separate private feedback from a public channel post, and ensure the requested output audience is authorized. Do not put sensitive diffs, tokens or broad tool results into a card simply because a room can display buttons.

**Checks:** two eligible reviewers click at once, the requester attempts self-approval, a member loses authority before clicking, the app is removed while a reply is in flight, a card is updated, and a duplicate callback arrives after a timeout. Test the authoritative decision and external effect separately.

### 7. App connectivity, egress and delivery semantics

**What Open WebUI does.** Open WebUI connects outward to the app, avoiding a public callback endpoint for the Open WebUI server. Its [app connection](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/socket/apps.py#L62) uses a WebSocket connection, credential and challenge-based verification; the [URL handling](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/utils/apps.py#L36) defaults to HTTPS and checks resolved destinations, with configured exceptions for private origins. The guide says each worker maintains a connection and reports aggregate connection status. An outward connection reduces one inbound-network requirement; it does not remove the need to trust and control the external service or its data access.

The pinned [app event publisher](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/utils/apps.py#L332) explicitly says events are lost on failure/restart; it rechecks membership and scope before sending. The [invocation path](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/utils/apps.py#L463) reports that a timeout can leave execution outcome unknown. The [mention handler](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/routers/channels.py#L1155) supplies the originating message ID as an operation ID and requires a receipt; a receipt is not proof of the downstream business effect.

**Our plan.** The [ingress proposal](../discovery/06-backstage-control-plane.md#L344) includes verified transport identity and event IDs; [per-session processing](../discovery/02-durable-execution-engine.md#L275) proposes deduplication and ordered Temporal signals. Existing gateway and network restrictions apply to integrations; app access would not be an alternative authority path.

**Recommendation.** Decide which events are best-effort UI signals and which are durable workflow commands. For the latter, persist an accepted event before acknowledgement, deduplicate using a stable producer/tenant-scoped identity, define ordering and retry windows, and reconcile unknown outcomes with the authoritative workflow and external service. Where effects cross transaction boundaries, use idempotent operations or a reconciliation/outbox strategy; do not promise exactly-once external execution merely because Temporal retries or an event has an ID.

Require approved destinations, connection-time network controls, credential rotation and revocation, per-app quotas, bounded payloads, and operational status. Treat manifests, cards, links and replies as untrusted; enforce our Markdown/link and attachment policies. Avoid app-to-app or bot-to-bot feedback loops with explicit origin and trigger rules, hop/cost limits and observability. Prevent a failing integration from blocking a committed human message, while clearly reporting any undelivered workflow action.

**Checks:** disconnect an app after it receives a command but before acknowledgement; restart during delivery; receive the same event twice on different workers; revoke scope during a pending call; and let two apps answer each other's messages. Verify no duplicated mutation and no success-shaped response when the result is unknown.

### 8. Queues, notifications and attention

**What Open WebUI does.** The [guide](https://docs.openwebui.com/features/channels/#key-features) describes editable/removable queued messages when a send or upload is in progress. The pinned [composer](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/src/lib/components/channel/MessageInput.svelte#L675) keys its client queue by user, channel and thread and waits on pending/error uploads. This is a send-queue UX, not evidence that a workflow's running execution has been steered or that the queue survives a browser/process loss. The guide also describes per-member mute, mentions, unread counts and notifications.

**Our plan.** `3.2.PL-05` and the [queue analysis in pass 1](#5-message-queue-follow-up-and-steering) distinguish follow-up from steering; the control-plane notes propose quiet hours and notification triage. The approval routing discussion in `3.6.PL-03` leaves group notification versus assignment unresolved.

**Recommendation.** Keep **send to conversation**, **queue workflow follow-up**, **steer active run**, and **stop** visibly distinct. Define ordering per thread versus per run, concurrent speakers and whether an accepted message is durably queued; give each message its own ID and delivery status. Recheck the actor, attachment and destination before delayed dispatch. A user changing a queued message must not silently alter an already accepted approval or active run.

Use mentions, unreads and optional mute/digest to manage attention without flooding an incident room. Notification previews and webhooks are separate disclosure destinations; enforce content and audience policy there too. A muted notification is not a cancellation of an assigned approval, and critical escalation rules should be explicit.

**Checks:** upload fails while later messages are queued; close the browser; send simultaneously from two participants; revoke a queued attachment; mute a room with an outstanding approval; and deliver a sensitive preview to a notification endpoint.

### 9. Optional encrypted discussions are a different tradeoff

**What Open WebUI documents.** Its [encrypted chats guide](https://docs.openwebui.com/features/channels/encrypted-chats/) describes an optional, temporary end-to-end encrypted conversation in a DM or private group, separate from normal channel history. It says messages are encrypted in browsers, not stored by the server, disappear when participants leave or reload, and are not searchable; a host leaving ends the chat. The guide also describes participant verification and deployment constraints. This is a documentation observation, not an independent cryptographic assessment or evidence that AI can automatically use the encrypted content.

**Our plan and recommendation.** This is not a stated platform launch requirement. End-to-end encrypted human discussion, server-side AI processing, searchable shared context, durable workflow evidence, moderation and legal retention have competing requirements. Sending plaintext to a model or saving a workflow transcript is a separate disclosure and may undermine the privacy expectation. If a customer asks for this capability, first decide whether to integrate an existing approved secure messenger and how explicit user consent, provider egress, audit and retention apply; do not present ordinary TLS, private channel membership or encrypted database storage as equivalent to end-to-end encryption.

**Checks:** a user requests AI summarization of a private encrypted discussion, an approver must preserve evidence, and a participant loses access. Explain what data leaves the encrypted environment and what remains recoverable before any opt-in action.

### 10. Decisions and acceptance scenario

| Topic | Existing proposal or related work | Decision to evaluate |
| --- | --- | --- |
| Shared workspace | Sessions, run views and optional external adapters (`3.5.PL-11`, `3.6.PL-19`, `3.6.UR-02`). | Use existing team messaging, build first-party rooms, or limit launch to task-oriented Backstage views. Shared rooms are not implied by SD-04. |
| Context and identity | Per-turn speaker auth, shared-channel tool narrowing and private-memory isolation. | Define thread-to-session mapping, context snapshot and participant/audience authorization, including handoffs and revocation. |
| Agentic search | Governed capabilities, RAG and source provenance. | Decide whether channel search is needed, which providers/scopes are approved and how snippets, citations and derived summaries remain access-controlled. |
| Cards and apps | Approval state machine, communication adapters and `CapabilityGateway`. | Decide whether external app participants are needed; specify installation, scopes, action validation, private handoff and durable command semantics. |
| History and delivery | Append-only task transcript, run stream and Temporal signal proposals. | Define edits/deletes, retention, replay, deduplication, queued-send UX and recovery without equating a socket or receipt with a committed effect. |

**Minimum cross-cutting scenario:** two engineers discuss a production incident in a shared thread. One requests an approved agent's analysis; a restricted log is available only to that requester, and another participant tags a second agent while the first run is active. A guest joins, an app is granted mention-only access, and an authorized reviewer receives a private approval. The app disconnects after a button click and a second reviewer clicks a stale card. Verify each turn's identity and context boundary, audience-safe output and attachment access, distinct run/approval state, one authorized decision, honest unknown/delivery states, and a Backstage handoff that does not grant access merely because someone can see the thread.

## Pass 6: Open Terminal

### Executive summary

Open Terminal is a separate machine API that gives Open WebUI a real execution environment: shell commands, files, processes, installed packages and optional browser/desktop capabilities. It can run in a container, on a server or directly on a developer's computer. Open WebUI's **Tether** desktop client is a separate way to connect a user's computer; the separate **Terminals** orchestrator manages container instances for teams.

The feature provides useful evidence for our open workstation decision, but it does not make workstation access necessary for a Backstage IDP:

1. **A hosted execution workspace and a developer-machine companion are different choices.** A sandboxed central workspace can run code against an approved repository snapshot or explicitly supplied files without accessing a developer's laptop. It cannot inspect their uncommitted changes or laptop-only services.
2. **The key advantage of a workstation is access to the actual local environment.** That is valuable for “works in CI but fails on my laptop,” but comes with endpoint installation, device identity, local consent, network and filesystem isolation, process cleanup and data-egress obligations. It is closer to an IDE/local-agent product than ordinary IDP orchestration.
3. **A folder picker is not a security boundary.** Tether documents an optional OS-enforced workspace sandbox on macOS and supported Windows, but not Linux; it also documents important exceptions and process-lifetime limitations. This is a more concrete reference than our discovery shorthand of a Git-root “jail.”
4. **Open Terminal's general shell is substantially more powerful than a typed capability.** A command can execute code, read accessible files, use credentials or contact network services outside the platform's normal tool calls. The gateway must not label arbitrary shell execution “read-only” merely because the user asked a read-only question.
5. **The file and preview UX is useful even without local access.** Browsable candidate files, diffs, process status and live previews can improve centrally hosted workflow review. They need revision-aware writes, safe rendering, isolation and explicit publication; they are not established launch requirements.
6. **Recommendation:** retain the existing recommendation to exclude a developer-workstation companion from launch unless a concrete, prioritized workflow needs it. Decide hosted execution, server-side browser automation, a workstation companion and local model inference independently. If local access is later approved, start with narrowly scoped operations and verified containment, not unrestricted remote shell.

These are recommendations, not new decisions. `3.4.UR-06` / SD-10 and `3.4.UR-07` / SD-11 remain unresolved. The capability map already recommends excluding workstation support at launch; this pass provides additional evidence rather than changing that decision.

### Review basis and limits

- The [Open Terminal overview](https://docs.openwebui.com/features/open-terminal/) and linked live documentation describe current product behavior; they may change independently of the source revisions.
- Open WebUI integration observations use the locally inspected revision pinned in the [original review basis](#review-basis-and-limits). Open Terminal is a **different repository**, inspected at [`a23c902f9e078da2c5792b059ece097eb6ff2856`](https://github.com/open-webui/open-terminal/tree/a23c902f9e078da2c5792b059ece097eb6ff2856); Tether sandbox observations cite its [pinned sandbox guide](https://github.com/open-webui/tether/blob/ee28d903831aa8543c40053141bd294c67def629/docs/sandbox.md). The independently selected revisions are not a tested compatible release set.
- This is a targeted source and documentation review, not a penetration test, OS containment verification, deployment, benchmark or assessment of every bypass path. We did not run code on a workstation or provision an Open Terminal instance.
- Licensing differs between products: the [Open Terminal repository](https://github.com/open-webui/open-terminal/blob/a23c902f9e078da2c5792b059ece097eb6ff2856/LICENSE) identifies MIT licensing; the live [Tether page](https://docs.openwebui.com/ecosystem/tether/) and [Terminals page](https://docs.openwebui.com/features/open-terminal/terminals/) describe enterprise licensing requirements for organizational/production use. Check the exact release, dependencies and applicable terms before any reuse or deployment; Open WebUI's own branding conditions were noted earlier.

### 1. What runs where

**What Open WebUI does.** Its [architecture overview](https://docs.openwebui.com/features/open-terminal/#how-the-harness-fits-together) places chat, models and tools in Open WebUI and execution on a connected Open Terminal machine. An admin can connect an already-running instance, install one on an [SSH machine](https://docs.openwebui.com/features/open-terminal/setup/ssh-machines/), or use an experimental [local machine](https://docs.openwebui.com/features/open-terminal/setup/local-machine/) on the Open WebUI server. “Local” in the latter guide means **local to the server**, not necessarily to the developer. [Tether](https://docs.openwebui.com/ecosystem/tether/) instead connects a user's own computer outward to Open WebUI. [Terminals](https://docs.openwebui.com/features/open-terminal/terminals/) is an additional orchestrator that provisions and reuses container instances.

| Environment | Access and benefit | Important limitation |
| --- | --- | --- |
| Centrally hosted isolated workspace | Approved repository snapshot or staged inputs, organization-controlled tools and compute; can continue when a laptop is offline. | Does not automatically have the developer's dirty working tree, laptop processes or device-specific state. |
| Dedicated remote host / SSH | Works in the remote user's actual files and environment; useful for a specific managed machine. | SSH reachability and OS-user privileges are broad authority, not a sandbox or per-action policy. |
| Server-local bare metal | Convenient access to the machine hosting the control plane. | Shares that OS user's authority; executing agent code beside the control plane has a particularly large blast radius. |
| Workstation companion | Can inspect selected uncommitted work and local-only services, potentially with much less setup duplication. | Requires client/device lifecycle, local security boundary, consent, availability and an explicit path for data leaving the device. |
| User-supplied snapshot / upload | No persistent connection to the workstation; the user selects what to share. | Data leaves the device, can be incomplete or stale, and cannot reproduce all live local state. |

**Our plan.** `3.4.UR-06` already recommends excluding a workstation companion at launch unless a concrete workflow requires it; `3.2.UR-02` discusses optional local Temporal workers. An organization-hosted private model, a local model on a laptop, server-side browser automation, and a code-execution sandbox are independent of that choice. `3.4.UR-07` / SD-11 separately leaves supported execution workloads and isolation depth open.

**Recommendation.** Make the first decision **what workflow needs execution**, then choose the least privileged environment capable of it. For IDP scenarios such as investigating CI failures, creating a reviewable patch, or analyzing an uploaded diagnostic bundle, evaluate an approved isolated runner first. Do not equate rejecting laptop access with rejecting all code execution; conversely, do not assume SD-11 already approves a general shell or every execution workload.

**Checks:** reproduce a committed CI failure centrally; investigate a failure caused only by an uncommitted edit or locally running dependency; and assess whether a deliberately exported diagnostic bundle would suffice. Record what each option cannot observe.

### 2. A workstation decision matrix

| Choice | Advantages | Costs and constraints | Suggested disposition |
| --- | --- | --- | --- |
| **No direct workstation access** | Simplest centralized authorization and operations; no endpoint agent or remote laptop authority. | No automatic access to local state; upload/paste or IDE handoff may be inconvenient and may disclose data. | Recommended launch default unless a specific use case changes the balance. |
| **User-selected upload or patch** | Explicit transfer and review; works with a central sandbox and existing task UX. | Copy can contain secrets, diverge from disk, or omit local dependencies; must be scanned, classified and authorized for the destination. | Useful fallback where policy permits; not “local processing.” |
| **Narrow read-only companion** | Can obtain selected local facts without granting a general shell or write access. | Still needs OS-enforced scope, device enrollment and egress policy; even a read can expose secrets or invoke risky helpers. | Consider later only for a demonstrated laptop-specific workflow, with no silent fallback to a broader mode. |
| **Sandboxed local workspace** | Can run builds/tests against selected local files while reducing ambient host access; keeps execution compute on device. | Native enforcement differs by OS; workspace data can still be changed or sent out; company endpoint controls and cleanup remain necessary. | Evaluate as a separately piloted capability if narrow reads are insufficient. |
| **Unrestricted host shell** | Maximum compatibility with installed tools and the actual developer environment. | Agent and any reachable code inherit broad user authority, credentials and network access; approval and audit alone do not contain it. | Do not treat as a safe default for an enterprise IDP; require a distinct risk decision if ever offered. |

**Important qualification:** “read-only” describes an enforced effect, not a command's name. Git configuration, hooks, external diff drivers, package scripts, Docker APIs and even reading a file can execute code or disclose data. A local connector should use carefully implemented, bounded operations with OS-level restrictions appropriate to the threat model, not rely on a shell-command allowlist alone.

**Decision criteria.** Before reconsidering launch scope, identify a named workflow and users, what local-only evidence it requires, why IDE tooling or an explicit export is inadequate, acceptable data flows, supported OS/device management, required permissions and recovery, expected adoption, and who operates the companion. Evaluate a small pilot against the central/export alternative using task success, time, consent burden, denied actions, data exposure and support incidents. This is an evaluation framework, not an arbitrary pass threshold.

### 3. Command execution and the capability gateway

**What Open WebUI does.** The pinned [execution endpoint](https://github.com/open-webui/open-terminal/blob/a23c902f9e078da2c5792b059ece097eb6ff2856/open_terminal/main.py#L1827) accepts a shell command, working directory and optional environment, starts a process, and returns a process ID, status and output. Its [runner](https://github.com/open-webui/open-terminal/blob/a23c902f9e078da2c5792b059ece097eb6ff2856/open_terminal/utils/runner.py#L100) uses a shell/PTY or pipe-based subprocess. Open Terminal's [environment helper](https://github.com/open-webui/open-terminal/blob/a23c902f9e078da2c5792b059ece097eb6ff2856/open_terminal/env.py#L7) removes inherited `OPEN_TERMINAL_` settings, but that is not a general guarantee that arbitrary host credentials or all other sensitive environment variables are absent.

The [connection guide](https://docs.openwebui.com/features/open-terminal/setup/connecting/#user-shell-tools) also describes optional tools to read a user's interactive shell and send input; in the pinned [integration](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/utils/machines/__init__.py#L715), those tools are filtered for automations and internal calls and can depend on a live shell. A shell containing a user's commands, output or prompts is a separate sensitive resource, not just another log.

**Our plan.** `CapabilityGateway` is intended to mediate authorization and effects; the [environment profile proposal](../discovery/04-tool-and-capability-registry.md#L116) covers images, network, limits and cleanup. The scope discussion of [execution profiles](../requirements/RELEASE-SCOPE.md#L545) distinguishes registered capabilities, packaged scripts and general terminals. The `WRITE_HIGH` approval proposal and SD-13 remain applicable.

**Recommendation.**

- Prefer typed operations such as “read a bounded status for this approved repository” or “run this registered verifier in an isolated workspace.” Where an approved workflow genuinely needs a general shell, expose it as an explicitly powerful execution capability with a separately approved environment and effect envelope.
- Every entry point—model tools, file browser, interactive terminal, direct API, MCP, process input, preview proxy and any nested agent—must be subject to its own authenticated, resource-scoped authorization. Wrapping only the initial `run_command` call in `CapabilityGateway` cannot govern arbitrary network requests, child processes or commands executed inside it.
- Use an execution identity with no ambient host/cloud credentials by default; broker narrowly scoped access outside the untrusted process where feasible. Treat package installation, build hooks, Git helpers and repository scripts as code execution. A passing command or exit code is not proof that the requested external outcome was achieved.
- Avoid remote control of a developer's existing terminal by default: its environment and history can contain secrets, and sending input can affect a process the platform did not start. If ever supported, obtain separate, local, time-bounded consent and make the target shell and resulting action unmistakable.

**Checks:** a supposedly diagnostic command invokes a project hook; output contains a token; a child process attempts network access; a command tries to use the user's existing shell; and a run is denied by the gateway but attempts the same effect from inside the sandbox.

### 4. Local consent, enrollment and data flow

**What Open WebUI documents.** [Tether](https://docs.openwebui.com/ecosystem/tether/) establishes an outward device connection and can be installed without enabling local execution. It says connection keys stay on the computer, while prompts, file content and tool results used in chat still pass through Open WebUI and the model services involved. The [SSH guide](https://docs.openwebui.com/features/open-terminal/setup/ssh-machines/) uses a separately trusted host fingerprint and a generated SSH key; it warns anyone with machine access can use the SSH user's files and commands. Removing a machine does not itself remove the authorized SSH key from the host.

**Our plan.** The [companion proposal](../discovery/04-tool-and-capability-registry.md#L415) suggests both central authorization and local restrictions/consent. The [hybrid-routing proposal](../discovery/02-durable-execution-engine.md#L516) suggests outbound Temporal polling. Neither a polling queue nor an outbound tunnel alone establishes trustworthy device enrollment, safe execution or private model inference.

**Recommendation if a companion is ever adopted.**

1. Enroll a managed device and bind it to a verified tenant and user; make active connections and eligible organizations visible. Use short-lived, revocable device credentials and authenticated channels; define logout, lost-device, ownership transfer, version updates and emergency revocation.
2. Require the organization's policy **and** the local user's explicit consent. Bind a consent to the device, requester, run, workspace, operation/effect, destination and duration; show whether the operation can modify files, access network or use a local service. Do not let a remote user or old approval silently broaden local access.
3. Display and enforce the data path: local filesystem → companion → platform → model/tool provider and any logs, artifacts or notifications. A credential remaining on the laptop does not mean data remains there. Local inference avoids a model-provider transfer only if the other hops and tools also satisfy the stated policy.
4. On sleep, offline, timeout, policy change or lost consent, hold or fail explicitly and reconcile the actual operation. Never silently send private local content to a cloud fallback or replace a missing local capability with a broader central identity. Central CI/repository state is not equivalent to a dirty workstation.

**Checks:** revoke a device during a running process; sign out while a request waits for consent; switch accounts; attempt a request from a different organization; lose network after a write; and request cloud fallback for local-only data. An acknowledged request must not be presented as a completed operation.

### 5. Tether's workspace sandbox: useful details and limits

**What Tether documents.** Its [pinned sandbox guide](https://github.com/open-webui/tether/blob/ee28d903831aa8543c40053141bd294c67def629/docs/sandbox.md#L3) says the optional sandbox constrains Open Terminal and its descendants to a selected workspace, private temporary storage and required program files. It is off for existing installations; network is off by default. It describes macOS Seatbelt and supported Windows ProcessContainer enforcement, but no Linux sandbox backend. The guide says startup fails closed if checks cannot enforce the requested policy and that an enabled setting is distinct from an active verified process.

The guide also qualifies the boundary:

- All Open WebUI connections in that Tether installation share the chosen workspace, and files **inside** it can be changed or deleted. The folder is not a backup.
- Local MCP commands, separately connected terminals and the explicitly unrestricted host shell are outside the workspace sandbox. Browser/desktop control and direct HTTP access are disabled while it is active.
- With network enabled, macOS can reach local-network and host services; Windows has different restrictions. An allowed service can itself act on data it receives.
- It rejects risky workspace choices including filesystem/home roots, outward or broken symlinks, hard links and nested mounts. It states the threat model excludes a malicious host administrator or concurrent hostile changes to mounts/links.
- On macOS, a detached process can outlive the terminal service and retain its original workspace access. Crash cleanup can leave temporary directories; the guide does not claim containment prevents resource exhaustion.

These are documented product properties, not independently verified guarantees. See [process lifetime and platform limitations](https://github.com/open-webui/tether/blob/ee28d903831aa8543c40053141bd294c67def629/docs/sandbox.md#L32).

**Our plan.** Discovery's local [Git-root jail and DLP proposal](../discovery/04-tool-and-capability-registry.md#L415) is not sufficient by itself. A path check or canonicalization alone does not constrain a general shell, services reachable over a network, or a process that outlives its lease.

**Recommendation.** If local execution is reconsidered, require an independently tested OS/device-specific enforcement design, with fail-closed startup and a visible **active** state. Enumerate *all* enabled execution paths and their boundaries, including MCP, browsers, interactive shells and pre-existing processes; disabling one path must not silently expose another unrestricted one. Decide whether per-run or per-organization workspace separation is required instead of assuming one selected folder is a safe multi-tenant boundary.

Enforce appropriate network, filesystem and process limits in the OS or approved isolation runtime, not only in the prompt or file browser. Design revocation around actual process-tree/container termination and report residual or unknown state; a restart or missed heartbeat does not prove a detached process stopped. Test links, mounts, race conditions, unsupported OS versions, crash cleanup, resource exhaustion and code acting through reachable local services.

**Checks:** enable sandbox on an unsupported OS, select a workspace containing links/mounts, change the allowed directory while a detached process runs, enable network access and call a local service, and attempt an out-of-sandbox MCP invocation. Confirm policy and UI describe the actual boundary.

### 6. Hosted isolation and workspace lifecycle

**What Open WebUI documents.** The [multi-user guide](https://docs.openwebui.com/features/open-terminal/advanced/multi-user/) distinguishes per-user accounts in one shared container from separate instances. It explicitly says the former is a workspace split, not a security boundary for mutually untrusted users. Terminals supports shared, per-user, per-chat or per-model instances; its [machine guide](https://docs.openwebui.com/features/open-terminal/terminals/orchestration/creating-terminals/) warns that model-scoped/shared instances share files and that connection managers with write access can view others' running instances. Its [overview](https://docs.openwebui.com/features/open-terminal/terminals/) describes idle cleanup while persistent home data can remain, and the Docker example grants the orchestrator access to the Docker socket.

**Our plan.** Candidate workspaces, environment profiles and independent verifier evidence are proposed in [P4/P9](../discovery/04-tool-and-capability-registry.md#L108); [sandbox threat notes](../discovery/07-nfrs-security-observability.md#L198) explicitly say a worktree is not a sandbox. SD-11 does not choose one universal implementation.

**Recommendation.** Scope workspaces to the isolation and sharing need—usually a run or explicitly authorized collaborative task, not a model identity. A per-user persistent workspace is convenient but can contaminate later runs through files, packages, processes and credentials. Track workspace owner, tenant, run/session, base revision, environment profile, creation/expiry and any intentional reuse. Pin approved images and dependencies where feasible; verify setup status before execution. Define idle timeout, run timeout, cleanup, crash recovery, disk quotas, backups/legal holds and whether artifacts survive teardown.

Require appropriate isolation for untrusted workloads: separate credentials, process and filesystem boundaries, network restrictions, CPU/memory/PID/disk limits and no privileged host mounts by default. Separate containers alone do not guarantee isolation on a shared kernel or shared network. The Docker socket grants powerful host-level control; its use by a trusted orchestrator is a separate risk from granting it to an agent's workspace. Select containers, a hardened runtime, an approved CI runner or VM-backed execution according to the actual threat model, not the label “Docker.”

For code repair, capture the base and candidate digest and test environment; protect independent verifier configuration from the agent. Publish a candidate patch or PR only through a separately authorized operation. Reusing an environment or seeing a green test does not prove reproducibility or that protected checks passed.

**Checks:** two runs by one user, two users with the same model, a persistent volume after idle cleanup, a crashed provisioner, cross-workspace network access, and a malicious build trying to alter verification configuration. Check actual cleanup and isolation, not just instance labels.

### 7. Files, uploads, edits and artifacts

**What Open WebUI does.** The [file browser](https://docs.openwebui.com/features/open-terminal/file-browser/) supports navigation, upload/download, editing, document previews, comparisons and file cards linked from chat. It documents an external-change check for editable spreadsheets. File cards read from the selected machine when opened and become unavailable when the machine is unavailable; they are live references, not necessarily immutable artifacts.

The [connection guide](https://docs.openwebui.com/features/open-terminal/setup/connecting/#chat-uploads) distinguishes a normal chat upload, which goes through Open WebUI processing, from `Filesystem` uploads to the terminal's working folder. In the latter mode, the model receives a path and may subsequently read the file with tools; the guide says Open WebUI does not extract/index that upload through the normal path. Passing a path is not a guarantee that contents never reach a model: commands can read and return them later.

**Our plan.** `ArtifactSink`, `3.5.PL-03/05`, attachment quarantine and the run inspector provide related building blocks. They do not automatically provide a general live file browser, filesystem editing or persistent workspaces.

**Recommendation.**

- For central workflows, expose an authorized, scoped candidate-file tree, diff and downloadable outputs if they materially help review. Label **live workspace file**, **immutable captured artifact**, and **published repository/PR** separately. If a live file is changed or the workspace expires, do not show an old reference as a reproducible snapshot.
- Apply upload size/type checks, quarantine, classification and malware/content handling consistently regardless of whether the destination is RAG, a sandbox filesystem or a local device. File paths and names can themselves disclose information. Reauthorize artifact access and check provider egress before tool results or previews leave the execution environment.
- Bind edits and previews to a workspace identity and version/digest; detect concurrent human/agent changes and provide refresh/diff rather than silently overwrite. A selected passage is a request unless the trusted mutation boundary enforces that exact scope. Do not assume Git ignores, working directory or a read-only UI control prevents a shell from accessing other paths.
- Track artifact provenance and retention independently of transient process logs or workspace volumes. Treat generated archives and documents as untrusted; download, extract and preview them safely.

**Checks:** attach a file in each upload mode; generate a file and modify it before opening its card; edit while the agent writes; expire the workspace; and upload an archive with a dangerous path or sensitive content. Verify what was scanned, persisted and actually supplied to the model.

### 8. Live website previews and browser boundaries

**What Open WebUI does.** The [web-development guide](https://docs.openwebui.com/features/open-terminal/use-cases/web-development/#how-port-detection-works) describes discovering listening ports and opening them through a Browser tab, either via a remote Chrome session or proxy. The pinned [port proxy](https://github.com/open-webui/open-terminal/blob/a23c902f9e078da2c5792b059ece097eb6ff2856/open_terminal/main.py#L2096) checks that a requested port is visible and forwards requests to localhost. The [security guide](https://docs.openwebui.com/features/open-terminal/advanced/security/#port-previews-run-sandboxed) says preview frames use a separate origin by default, with an optional same-origin relaxation. The [file browser guide](https://docs.openwebui.com/features/open-terminal/file-browser/#html) similarly distinguishes sandboxed HTML preview from an optional broader iframe setting.

**Our plan.** `3.6.PL-15` proposes Markdown hardening, and server-side browser automation remains a separate SD-10 question. Neither automatically establishes safe live preview of an arbitrary application served from a sandbox.

**Recommendation.** A live preview is useful for generated Backstage components or documentation, but is active untrusted code, not an ordinary screenshot. If included, bind an authenticated preview to an authorized run/workspace and an explicitly exposed service, with revocation and expiry. Use an isolated origin and restrictive frame/CSP, cookie and storage boundaries; do not forward platform credentials to the preview. Control proxy targets, methods, redirects, WebSockets and reachable networks so preview routing cannot become general access to internal services. Remote browser sessions also need their own profile, credentials, egress and lifecycle policies.

Show whether a view is an interactive live server, a static file or a screenshot, and whether it is stale or unreachable. Stop or expire the server according to its run policy; a tab closing does not necessarily stop it. An isolated browser frame protects the UI origin but does not stop the **server process** from accessing its own allowed network or filesystem.

**Checks:** preview active HTML attempting to read Backstage cookies, an external image beacon, a server redirect to an internal address, an unexpected listening port, a revoked run and a browser reconnect after the server changes. Validate both browser isolation and server-side network controls.

### 9. Process lifecycle, retries and audit

**What Open WebUI does.** The [configuration guide](https://docs.openwebui.com/features/open-terminal/advanced/configuration/) says `run_command` normally returns immediately with a process ID; its optional wait controls how long the request waits for output, not a general execution deadline. The pinned [status and kill API](https://github.com/open-webui/open-terminal/blob/a23c902f9e078da2c5792b059ece097eb6ff2856/open_terminal/main.py#L1904) supports offset-based output reads and graceful/forced termination. The [runner](https://github.com/open-webui/open-terminal/blob/a23c902f9e078da2c5792b059ece097eb6ff2856/open_terminal/utils/runner.py#L160) attempts process-group signaling; that is useful, but not proof that every detached child or external side effect stops. The configuration guide also describes process log retention; command output and logs may contain sensitive data.

**Our plan.** Temporal owns durable workflow progress, while [operation handles and reconciliation](../discovery/04-tool-and-capability-registry.md#L133) and cancellation are proposed. A local process handle or terminal server's in-memory status is not a replacement for durable workflow state.

**Recommendation.** Model command admission, starting, running, output collection, exit, cancellation requested, confirmed stopped and unknown separately. Bind a stable operation ID to tenant/run/workspace/attempt and persist the remote handle; do not re-run a possibly side-effecting command blindly after a lost response or worker retry. Reconcile what actually happened, and distinguish retries that start a fresh workspace from resuming an existing process. Protect raw logs and apply bounded output, redaction, retention and appropriate access before showing or passing them to a model.

Cancellation should propagate to the execution environment and be verified as far as the isolation mechanism allows. Report orphaned/detached processes and unknown external effects honestly; neither an HTTP timeout nor a Temporal cancellation reverses a committed file or external mutation. Long-running servers need an explicit lifetime and teardown owner.

**Checks:** process returns `running` with no output, client disconnects after start, a worker retries after an unknown result, a process detaches, a server outlives the run, and a stop request races with an external write. Confirm the final state and audit evidence.

### 10. Nested coding agents and workspace instructions

**What Open WebUI documents.** The [agent guide](https://docs.openwebui.com/features/open-terminal/agents/) says a machine can launch installed coding-agent CLIs through ACP or other adapters, with tool requests and approvals shown in chat. Some agents have their own reviewers in Auto mode; it also notes that regenerating or forking a chat does not rewind workspace file changes. The [connection guide](https://docs.openwebui.com/features/open-terminal/setup/connecting/#agentsmd) describes reading workspace `AGENTS.md` on each message. The pinned [integration](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/utils/machines/__init__.py#L854) reads bounded files and inserts their contents as user-message context.

**Our plan.** The chosen platform direction uses Vercel AI SDK reasoning, Temporal orchestration and a governed capability boundary. A separately launched coding agent could have its own tools, approval behavior, model credentials and provider egress; adding it is a separate architecture decision, not a necessary consequence of providing a shell or a file browser.

**Recommendation.** Do not assume that observing a nested agent's tool-request UI means every action goes through our `CapabilityGateway`. If such integration is considered, explicitly define execution ownership, tool mediation, provider identity, permissions, budget, cancellation, transcript provenance and compatibility with the selected runtime. A protocol adapter or model picker alone does not establish those invariants.

Treat repository instructions, setup scripts, agent configuration and tool output as lower-trust inputs. They cannot expand capabilities or override organization policy merely because they are named `AGENTS.md`. Pin and review any organizational instructions that have privileged effect. A conversation fork is not a filesystem checkpoint: offer a versioned candidate snapshot or clearly explain that edits and external effects remain.

**Checks:** a repository instruction requests an unapproved network destination, a nested agent uses its own credentials, a fork is created after a file edit, and a nested process continues after the parent run is cancelled.

### 11. Suggested decisions and acceptance scenarios

| Decision | Related proposal | What to decide |
| --- | --- | --- |
| Developer workstation | `3.2.UR-02`, `3.4.UR-06`, SD-10 | Keep out of launch absent a named use case, or specify an explicitly scoped pilot and operational owner. |
| Hosted execution | `3.4.UR-07`, SD-11, P4/P9 | Which workflows need execution, which interfaces they receive, and the isolation/evidence requirements for each. |
| Browser and previews | `3.4.UR-06`, `3.6.PL-15` | Decide server-side browser automation and live preview separately; define origin, network, credentials and lifetime. |
| Workspace UX | `3.5.PL-03`, `3.6.PL-05` | Decide whether run-scoped file browsing, diff, edit and preview are useful; distinguish live files from durable artifacts. |
| External agents | Runtime and gateway direction | Decide whether nested CLI agents are supported at all and, if so, how platform policy and provenance are enforced. |

**Central scenario:** a workflow investigates a failing CI build, checks out an authorized immutable revision in an isolated workspace, runs an approved verifier, and produces a candidate patch and optional preview. A test script attempts outbound access and the worker loses contact after starting a command. Verify isolation, operation reconciliation, evidence bound to the actual candidate/environment, safe preview and separate authorization before publication.

**Workstation scenario, only if later approved:** a developer asks why their uncommitted code fails locally. A managed companion is enrolled and explicitly authorized for a bounded workspace and operation. The laptop sleeps after a local process starts, the user's consent is revoked, and the central run considers a cloud fallback. Verify no unapproved access or data transfer, honest unknown process state, no automatic broader fallback, and an explicit comparison with the upload/IDE alternative.

## Pass 7: Extensibility

### Executive summary

Open WebUI offers several very different kinds of extensibility under one approachable interface: in-process Python Tools and Functions, external MCP and OpenAPI servers, Markdown Skills, and reusable slash-command Prompts. The UX makes capabilities easy to discover and reuse, but these mechanisms do **not** have equivalent authority or isolation.

The most useful ideas for our platform are:

1. **Make approved capabilities understandable and discoverable.** Show their purpose, origin, access, current availability and authentication state; consider on-demand schema search only when a real workflow needs it.
2. **Separate authoring, review, publication and use.** An editor, version history and rollback are useful, but executing a plugin during save and dynamically activating unreviewed code conflict with our proposed controlled registration model.
3. **Treat discovered external tools as candidates, not permissions.** MCP and OpenAPI can reduce integration effort, but descriptions, schemas, auth and actual effects need explicit admission and per-invocation enforcement.
4. **Give skills a practical reading experience.** Skill manifests, bounded file reads, search and conflict-aware edits are valuable alongside our proposed digest-pinned skill loading. A skill is instructions and supporting files, not authority to execute its scripts.
5. **Consider typed slash-command forms as a user experience, not a new policy engine.** Preserve the distinction between a user's task template, a governed workflow prompt and higher-authority runtime instructions.
6. **Define mandatory enforcement at actual data and execution boundaries.** Optional message filters and model-chosen approvals are not substitutes for deterministic gateway, egress and approval controls.

These are **evaluation findings and recommendations**, not new launch commitments. In particular, SD-09 leaves external MCP consumption and custom write-server authoring unresolved; SD-18 leaves parts of the skills supply chain unresolved; and broad tool discovery is a separate design question. SD-22 includes the specific proposal for virtual tool clustering, not necessarily every discovery approach. No change to those decisions is made here.

### Review basis and limits

- Scope is the **Extensibility** feature set from the [features page](https://docs.openwebui.com/features/), including Tools, Functions, Tool Search, MCP, OpenAPI, Skills and Prompts. Related workstation execution is covered in Pass 6.
- Source observations refer to the local Open WebUI clone at commit [`926f826eaef6179c092a936eede6c7363e425975`](https://github.com/open-webui/open-webui/tree/926f826eaef6179c092a936eede6c7363e425975). Code links are pinned; live documentation may describe a different or later revision. This is a targeted source and design review, not a runtime test, exhaustive security audit or compatibility certification.
- Our comparisons refer to **proposed** behavior in the discovery notes and [capability map](../requirements/RELEASE-SCOPE.md). Some notes conflict or await decisions; they are not evidence of an implemented platform.
- Consult the applicable [Open WebUI license](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/LICENSE) and dependency terms before reusing code or assets. This analysis recommends evaluating ideas, not copying a plugin.

### 1. Different extension types need different trust boundaries

| Open WebUI mechanism | What it provides | Our relevant direction | Assessment |
| --- | --- | --- | --- |
| **Python Tool** | Model-callable Python running inside the server. | Typed capabilities and drivers dispatched through `CapabilityGateway` (`3.4.PL-02`). | Useful authoring ergonomics; do not treat in-process arbitrary code as a sandboxed tool. |
| **Function** | Pipe/model integration, message Filter, user-triggered Action or system Event. | Workflow/runtime extension points and Backstage plugins; mandatory boundary controls. | Separate provider adapters, optional transformations, UI actions and event handlers by authority and lifecycle. |
| **MCP / OpenAPI** | External services advertise operations over HTTP; MCP is a protocol, OpenAPI describes HTTP APIs. | `NativeAdapter`, `HttpIntent` and proposed governed MCP adapters. | An external process enables isolation and scaling but does not itself guarantee either. SD-09 remains open for MCP. |
| **Skill** | Markdown instructions with supporting files, optionally loaded on demand. | Skill bundles and `load_skill`; SD-18 covers supply-chain choices. | Reusable procedural guidance is not an executable capability or a permission grant. |
| **Prompt** | A slash-command task template, potentially with a user-input form. | Proposed versioned prompt assets and workflow input contracts. | Useful task UX, but not the same as the agent's system prompt or a capability pack. |

Open WebUI's [extension overview](https://docs.openwebui.com/features/extensibility/) distinguishes in-process Python from HTTP integrations, while its [Functions guide](https://docs.openwebui.com/features/extensibility/plugin/functions/) describes Pipe, Filter, Action and Event hooks. Its [Skills](https://docs.openwebui.com/features/workspace/skills/) and [Prompts](https://docs.openwebui.com/features/workspace/prompts/) are workspace assets, not Python plugins. A shared UI label should not obscure whether an item supplies instructions, runs code, accesses credentials, makes external requests or changes platform behavior.

**Recommendation.** Present these as separate asset types with explicit owners and lifecycle. Distinguish *can author/import*, *can approve/publish*, *can discover*, *can configure*, and *can invoke*. A workflow or model binding may narrow the available set but must not grant the caller capabilities they lack. Explain the run location and possible effects before enabling an integration.

### 2. In-process plugins and the cost of one-click installation

**What Open WebUI does.** Its [plugin documentation](https://docs.openwebui.com/features/extensibility/plugin/development/under-the-hood/) explicitly warns that Tools and Functions execute arbitrary Python inside the application process, not in a sandbox. The pinned [loader](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/utils/plugin.py#L208) can install declared dependencies and executes module-level code. The pinned [Tool creation path](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/routers/tools.py#L546) and [Function creation path](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/routers/functions.py#L197) load code before storing the new record. Thus even a save or load check can have effects; an inactive entry is not a safe place to execute untrusted code.

The live guide also notes that disabling or deleting a plugin does not necessarily undo module-level side effects such as monkey-patches or background tasks. Import popularity is not a security review. Installing dependencies expands the supply-chain and runtime surface, and asynchronous execution does not provide isolation or resource guarantees.

**Our plan.** CD-14 proposes startup validation and a post-boot frozen registry; `3.1.PL-11` describes a capability-pack contract, not a commitment to third-party pack distribution. SD-18 leaves that distribution and related supply-chain choices open. [Discovery](../discovery/07-nfrs-security-observability.md#L280) describes the registry immutability gate.

**Recommendation.** Do not adopt direct community-code execution in the Backstage or worker process as a self-service feature. If an authoring UI is useful, save unexecuted drafts separately, run validation and any test execution in an appropriately isolated environment, and publish reviewed, versioned artifacts through the normal build/deployment or approved admission process. Review dependencies, permissions, network access, licensing and provenance; bind approval and test evidence to the exact artifact and configuration. Separate development convenience from production activation.

If a later design permits live configuration or remote integrations, reconcile it explicitly with the frozen registry: for example, pre-register an adapter and admit versioned definitions through a controlled mechanism, rather than silently registering arbitrary executable handlers after boot. This is a design option, not an already-settled exception to CD-14.

**Checks:** saving code with top-level side effects, a dependency that changes after review, revoking an extension while it has active processes, and rolling back code that changed shared runtime state. Verify that testing and rollback do not themselves grant production authority.

### 3. Version history is not a complete release or rollback

**What Open WebUI documents.** [Tool history](https://docs.openwebui.com/features/extensibility/plugin/tools#version-history) supports saving versions, comparing them and setting an older version as Production. Tool versions include name, description, translations and code, but current access settings and valves remain attached to the tool; an incompatible valve configuration prevents promotion. [Function history](https://docs.openwebui.com/features/extensibility/plugin/functions#version-history) similarly retains current valves and Active/Global settings. [Prompt history](https://docs.openwebui.com/features/workspace/prompts/) versions content, while command, tags and some metadata changes do not create a content version. [Skill history](https://docs.openwebui.com/features/workspace/skills/) covers the instruction and supporting files.

**Our plan.** Immutable agent/workflow revisions (`3.1.PL-05`), proposed skill pinning, and the [prompt-pack discussion](../requirements/RELEASE-SCOPE.md#L160) already recognize that reproducibility involves more than a text edit.

**Recommendation.** Offer an understandable compare-and-promote workflow where it is useful, but define a **release identity** encompassing the admitted artifact digest, relevant configuration and schema, bindings, policy version, dependency/runtime image and approval/evaluation evidence. Store secret *references or versions*, not secret values. Separately record the actually resolved model and effective run configuration.

Rollback must be a new authorized change: check current policy, compatibility and revocation, and describe whether it affects only new runs or also running ones. Restoring old code cannot undo external writes, revoke credentials already disclosed, remove arbitrary process-level side effects, or recreate an identical model response. Do not promise that version history alone reproduces a run or rolls back its consequences.

**Checks:** promote old code with a changed secret scope or valve, change access without changing content, revoke a skill mid-run, and roll back after an external side effect. Ensure the UI distinguishes configuration history, artifact history and audit evidence.

### 4. Tool Search: a concrete alternative to putting every schema in the prompt

**What Open WebUI does.** Its experimental [Tool Search](https://docs.openwebui.com/features/extensibility/plugin/tools#tool-search) is off by default. It can defer large definitions, optionally list short descriptions, and offer `search_tools` plus a generic `call_tool` dispatcher. The pinned [implementation](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/utils/tool_search.py#L85) leaves the provider's tool array unchanged after discovery; search returns definitions in tool results and the dispatcher unwraps calls for normal processing. It supports lexical BM25, embeddings and an external Decisions API. The dispatcher can batch independent calls, but its own description says results and approvals are per call and execution is not atomic.

This preserves a potentially stable provider tool list, but adds a search round trip and a generic wrapper whose arguments are JSON-encoded strings. Descriptions can still consume tokens or contain adversarial instructions; an external ranking service can receive queries and tool metadata. The [dispatcher](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/utils/tool_search.py#L211) checks that a named tool is available; it does not demonstrate that the model previously searched for it. Search is a discovery aid, not an authorization proof.

**Our plan.** The [tool-selection discussion](../requirements/RELEASE-SCOPE.md#L6035) favors explicit workflow/step capability sets and says embedding-guided clustering is not required. [Category discovery](../discovery/04-tool-and-capability-registry.md#L963) and the authorization cascade are proposed; broad discovery remains a separate question, not a necessary consequence of a large registry.

**Recommendation.** Start with scoped, explicitly declared capabilities. If an open-ended agent demonstrably needs a broader set, evaluate lexical search and a stable generic dispatcher against direct typed schemas and curated groups. Search only already eligible, admitted descriptors; recheck current tenant, principal, resource, effect, approval and kill-switch policy for **each** actual invocation. Never allow a generic dispatcher, batch or previously returned schema to bypass the gateway or extend the workflow's ceiling.

Preserve the resolved capability ID and version, individual call IDs, validated arguments, approvals, outcomes and partial failures in the run record. Do not promise batch atomicity, exactly-once side effects or dependent-call ordering. Treat discovery descriptions and search results as lower-trust data. Avoid sending queries or registry metadata to external rankers unless permitted by data-routing policy.

**Evaluation:** compare real eligible tool sets and representative tasks for correct-tool recall, task success, schema/context tokens, provider cache behavior, latency, cost, malformed arguments and policy leakage. Include a relevant tool missed by search, near-duplicate names, revocation between discovery and execution, and a batch containing both an allowed read and a denied write. No universal tool-count threshold is established.

### 5. MCP and OpenAPI: convenient discovery, different semantics

**What Open WebUI documents.** Native MCP uses Streamable HTTP; stdio and older SSE servers can be connected through the documented `mcpo` proxy ([MCP guide](https://docs.openwebui.com/features/extensibility/mcp/)). The guide describes admin-managed server connections, several auth modes, and per-user OAuth 2.1 grants. Its OAuth discovery check only validates discovery, not that a tool can be listed or executed. OpenAPI connections can expose operations as model tools; the [integration guide](https://docs.openwebui.com/features/extensibility/plugin/tools/openapi-servers/open-webui/) says operations lacking `operationId` are omitted. The pinned [converter](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/utils/tools.py#L1279) constructs tool schemas from the spec's operations and parameters.

An OpenAPI document describes an API, not whether an operation is authorized, safe, idempotent or appropriate for a model. An HTTP `GET` is not proof of harmless behavior, and MCP metadata or a matching fingerprint is not proof of trustworthy server behavior. Conversely, an OpenAPI service can be just as powerful as an MCP service; the protocol label alone does not determine risk. The documentation's optional cookie forwarding illustrates why forwarding an application's session to another server deserves explicit scrutiny.

**Our plan.** [External MCP proposals](../discovery/04-tool-and-capability-registry.md#L1039) include schema/description fingerprinting, controlled egress, token brokering and gateway mediation. `3.4.PL-14` conflicts with SD-09 about launch scope; the map explicitly flags that inconsistency. The same registry also proposes typed HTTP intents. Do not read those notes as approval to auto-expose all operations in an arbitrary specification.

**Recommendation if either integration is adopted.**

- **Admission:** Review the server owner, endpoint, transport, operations, data flows and dependency chain. Map each approved operation to a stable, namespaced capability ID, canonical input/output contracts, effect/risk and resource policy. Detect missing or duplicate operation IDs, unsupported schema constructs and lossy conversion; report omissions instead of silently claiming full coverage. Review spec and tool-definition drift before exposing changed behavior.
- **Network and identity:** Apply destination-specific URL, DNS and redirect controls, including spec retrieval and OAuth metadata/token endpoints; internal destinations need explicit policy rather than a blanket assumption that private addresses are always safe or always forbidden. Bind OAuth issuer, audience, scopes and user/tenant identity; inject minimal credentials at the transport boundary and avoid forwarding unrelated browser cookies or tokens. Reauthorize after revocation or expired grants.
- **Execution:** Validate actual arguments and targets, classify effects independently of server-provided hints, obtain required approval and invoke through the gateway in a durable Activity. Treat results as untrusted, bounded data. Define timeouts, rate limits, output handling and reconciliation for ambiguous writes; retry only where the actual operation's contract permits it.
- **Lifecycle:** Pin the reviewed definition and preserve its identity in the run. A proxy changes transport, not trust or execution privileges: a stdio proxy still runs a process somewhere, and an external server still has whatever network and credentials it is given.

**Checks:** spec adds an unreviewed write, an endpoint has no or duplicate operation ID, schema conversion loses a constraint, OAuth discovery succeeds but the grant lacks scope, a redirect reaches an unapproved host, a credential is revoked, and a write commits before the connection fails. Show discovery, authentication and actual invocation health separately.

### 6. Filters, actions and events: useful seams, not automatic guardrails

**What Open WebUI documents.** Its [Filter guide](https://docs.openwebui.com/features/extensibility/plugin/functions/filter/) distinguishes `inlet` once per user turn, `request` before each provider call, streamed output and completed output. Tool loops can produce multiple provider calls, so a transformation intended to apply on every call needs a different seam from one intended once per turn. The guide warns repeated request transforms should be idempotent and describes different error behavior for each hook; some output-hook failures are logged and ignored. Optional filters can be user-toggleable. Actions can invoke code from message buttons, and Event functions can react to lifecycle events ([Functions guide](https://docs.openwebui.com/features/extensibility/plugin/functions/)).

**Our plan.** `ModelExecutor` egress, `CapabilityGateway` input/output handling, `EventBroker`, storage and telemetry boundaries each have proposed responsibilities; BD-09 leaves the egress-redaction model unresolved. One chat inlet or completed-message filter cannot enforce all those boundaries.

**Recommendation.** Define a small set of typed extension seams with ordering, scope, data visibility, version, concurrency and failure semantics. Keep optional UX transforms distinct from mandatory security policy. Apply required checks at the actual outbound model/tool request and before persistence, telemetry and user delivery, including tool-loop continuations, retries, streaming and non-chat entry points. Critical controls must not be toggleable by the subject they govern or silently bypassed when a hook fails.

Be explicit about streaming: sensitive content can cross a boundary before a completed-response filter runs, and patterns can span chunks. A safe streaming design may need buffering or another validated approach; never claim an outlet retroactively protects emitted content. Make repeated transforms idempotent where required, and avoid storing request-specific state in shared extension instances. Route action buttons and event-driven work through the same authentication, authorization, durable execution, approval and audit contracts as other entry points.

**Checks:** a secret split across stream chunks, a tool result added on a later provider call, an optional filter disabled, a mandatory filter unavailable, a retry applying a transform twice, and an event or message action attempting a privileged write. Verify no earlier stream or telemetry output escaped the intended boundary.

### 7. Approval is not a model's judgment about its own call

**What Open WebUI documents.** [Tool approval](https://docs.openwebui.com/features/extensibility/plugin/tools#tool-approval) is experimental and off by default. When enabled it offers full-access, ask and optional Auto modes. The default Auto engine asks the chat model to flag whether its own call needs approval; a separate Decisions API engine is also documented. The guide says channel replies use full access, while automations use Auto when offered and otherwise full access. Those are documented product choices, not a claim that every deployment enables them.

**Our plan.** `CapabilityGateway`, effect/risk classification, resource-scoped authorization and proposed durable approvals apply independently of whether a model believes a call is safe. SD-13 leaves aspects of high-risk approval policy unresolved.

**Recommendation.** Do not let a probabilistic classifier or user-selected chat mode lower a deterministic policy floor. A model or secondary classifier may propose a higher review level or assist a human, but the platform should decide the minimum from the admitted capability, actual arguments, target, principal, tenant and policy. Bind approval to the specific proposed action and recheck authorization, policy and target at execution; define expiration and changed-argument behavior. Channels, schedules, API calls and nested agents must not become bypasses simply because their UI differs.

**Checks:** the model marks a destructive action safe, a tool description contains instructions to skip approval, a channel requests the same action as chat, and arguments change after approval. An approved read must not authorize a subsequent write.

### 8. Skills: progressive disclosure without implied execution

**What Open WebUI does.** The [Skills guide](https://docs.openwebui.com/features/workspace/skills/) describes selected and model-bound skills, `$` mentions, a name/description manifest, on-demand reads, supporting files, version history and private-by-default sharing. Its loading behavior depends on configuration: with skill tools selected skills normally load before an answer, while an optional lazy setting changes that; without skill tools selected instructions are injected differently. Switching a skill off in chat does not necessarily remove it from the available manifest, so “not selected” is not equivalent to “inaccessible.”

The pinned [`view_skill` and `read_skill_file`](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/tools/builtin.py#L3840) check access and track a workspace skill's version in chat context for later reads. The same source has bounded text search and [conflict-aware agent edits](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/tools/builtin.py#L4151). Machine-hosted skills have a different file-access path. The guide describes import previews and rejecting archive links or special files; scripts included in a bundle remain files until some separate execution mechanism runs them.

**Our plan.** [Skill bundles and eligibility](../discovery/01-workflow-authoring-sdk.md#L133), digest-pinned [`load_skill`](../discovery/04-tool-and-capability-registry.md#L980), personal draft proposals and SD-18 already cover much of the underlying idea. The release discussion explicitly says skill declarations do not grant permissions and executable skill profiles are a separate decision.

**Recommendation.**

- Show eligible skills with source, owner, purpose, revision, trust level, required capabilities and execution compatibility. Distinguish explicitly selected, available-for-discovery, loaded and unavailable/revoked; say which content actually entered the model's context.
- Evaluate a bounded file tree, paged reads and search with truncation/continuation markers for large bundles. Bind all reads and supporting files to the same admitted immutable snapshot; reauthorize each read. A machine or repository's mutable local skill should not silently inherit the trust of a centrally reviewed bundle.
- Treat all skill metadata and content according to its provenance; names, descriptions and `$` mentions do not override higher-priority policy. A skill can request tools or an execution profile, but only the platform can authorize and provision them. Import previews, archive/path limits, scanning and review are admission aids, not proof of safety.
- If personal or agent-authored drafts are offered, use version-aware edits and explicit conflicts. Shared publication still follows the chosen SD-18 review/admission path; an agent's draft must not become live organizational guidance merely because it was saved.

**Checks:** a skill changes between its manifest and file read, access is revoked after selection, an archive contains traversal or links, a skill requests a disallowed tool, an edit races with a human, and a local machine advertises a skill with the same name as a curated one.

### 9. Prompts: typed forms for reusable user requests

**What Open WebUI documents.** [Prompts](https://docs.openwebui.com/features/workspace/prompts/) provide slash commands, optional typed inputs, sharing and content-version history. Input types include text, numbers, selections and dates. Some system variables access personal or browser data: clipboard and location depend on browser permission and environment. The guide distinguishes slash-prompt variables from variables in model system prompts and documents different substitution behavior by context.

**Our plan.** The [prompt-pack discussion](../requirements/RELEASE-SCOPE.md#L160) proposes named, versioned and evaluated workflow prompts with typed contracts, but explicitly does not settle a prompt-pack API or governance model. Workflow input schemas and Backstage UI already provide relevant building blocks; a user-facing slash-command library is not automatically implied by those proposals.

**Recommendation.** Evaluate a curated task-template picker or slash command for repeated IDP requests, such as a service incident summary with a required entity and time window. Render a form from a server-validated contract, preview the populated request, and let the user edit or cancel before submission. The UI's field type is convenience, not server-side validation or authorization; resolve entity references and access under the invoking principal.

Keep personal drafts, shared templates and privileged system/workflow prompts in distinct scopes and authority levels. Record the template revision and relevant rendered-input provenance subject to retention and redaction policy. Dynamic clipboard, location, identity or group values require explicit purpose, consent where applicable and provider-egress checks; avoid collecting them just because a placeholder exists. Unavailable variables must produce an explicit, understandable result rather than silently sending misleading text.

For production workflow prompts, continue to evaluate the prompt, model, tools and output contract together; changing a user template must not modify system policy or give its author new capabilities. A slash command may start a workflow or populate chat, but the resulting operation retains its normal review and approval requirements.

**Checks:** invalid or missing typed fields submitted directly to the API, a revoked template, a malicious variable value, unavailable clipboard access, and a shared template that names a resource the current user cannot access.

### 10. Suggested decisions and acceptance scenarios

| Decision or evaluation | Existing direction | What remains to decide |
| --- | --- | --- |
| External MCP | `3.4.PL-14`, `3.4.UR-09`, SD-09 | Whether to consume external servers or author write servers at launch; reconcile the conflicting launch label. |
| External OpenAPI | `HttpIntent`, gateway contracts | Whether any generic spec-import UX is needed, which operations can be admitted, and how lossy schemas and drift are handled. This is not automatically decided by SD-09. |
| Tool discovery | `3.4.PL-13`, `3.4.UR-10` / SD-22 | Whether a broad, searchable tool experience is needed beyond explicitly scoped workflow tools; evaluate real recall, cost and leakage. SD-22 specifically names virtual tool clustering, not every search approach. |
| Skill authoring and distribution | `3.1.UR-03`, SD-18 | Which curated, personal, agent-authored or third-party paths are supported and how admitted revisions are read and published. |
| Prompt UX and extensions | Prompt-pack discussion; CD-14 | Whether user-facing slash templates, draft editors or controlled extension seams are worthwhile; keep them separate from live code registration. |
| Mandatory boundaries | `3.4.PL-02`, BD-09, SD-13 | Determine actual redaction and approval contracts across streaming, tool calls, events and all entry points. |

**End-to-end scenario:** a user selects a curated incident-triage template, supplies an authorized service, and an agent discovers an approved diagnostic capability. A connected server changes its advertised schema while the run is waiting for authentication, then the agent proposes a write. Verify pinned-definition drift handling, per-user authentication, reauthorization, resource-bound approval, safe output and an honest result if the external write's outcome is unknown.

**Skill scenario:** an agent loads a reviewed skill, pages through a supporting file, and proposes an update while another author changes it. Verify the run sees one admitted snapshot, the edit conflicts rather than overwriting, the draft cannot publish itself, and any requested tool or script remains independently authorized.

## Pass 8: Authentication & Access

### Executive summary

Open WebUI combines identity-provider sign-in, user and group provisioning, resource sharing, interactive MFA and API credentials. Its administration screens and access-preview UX are useful references, but the platform's durable agent runs introduce additional questions: **whose authority is being used, how current is it, and what happens to work already in progress when that authority changes?**

The most useful findings for our platform are:

1. **Reuse the host's identity stack rather than build a parallel login system.** Backstage identity and permission integration is the existing direction; SSO, directory sync, MFA and service credentials still require deployment-specific configuration and operational ownership.
2. **Make effective access explainable.** Show direct and inherited group membership, resource sharing, and relevant policy constraints, while treating the preview as advisory and rechecking at execution.
3. **Treat deprovisioning as a multi-system process.** IdP disablement, Backstage identity and membership, browser sessions, offline tokens, provider grants, live streams and running workflows can have different propagation and revocation behavior.
4. **Do not equate MFA at sign-in with authorization of every action.** Programmatic credentials and durable jobs may outlive the interactive session. Sensitive approvals may require a separately defined, verifiable assurance and freshness policy.
5. **Differentiate human identity, automation identity and downstream provider standing.** A user token, a service credential and an upstream OAuth grant are not interchangeable, and an expired user grant must not silently become a more powerful service identity.
6. **Avoid assuming instant revocation.** Rechecking only helps if the underlying identity and policy information is fresh; already dispatched external operations and already issued access tokens need explicit, honest handling.

These are recommendations and questions for requirements work, not new launch decisions. SD-01 (tenancy), SD-08 (provider standing and refresh-token custody), SD-13 (approval-policy authority), and BD-05 (identity across Temporal) remain unresolved.

### Review basis and limits

- Scope is the **Authentication & Access** feature set on the [Open WebUI features page](https://docs.openwebui.com/features/): RBAC, SSO/OIDC/LDAP, SCIM, API keys and MFA, plus their interaction with long-running work.
- Source observations refer to the local Open WebUI clone at commit [`926f826eaef6179c092a936eede6c7363e425975`](https://github.com/open-webui/open-webui/tree/926f826eaef6179c092a936eede6c7363e425975). Code links are pinned. Live Open WebUI and Backstage documentation can change independently and is identified as documentation, not evidence that the checked-out platform has that configuration.
- This is a targeted source and design review, not a penetration test, deployment validation, SCIM conformance test or claim that all identity providers behave alike. Our discovery and release-scope notes describe **planned** behavior, including unresolved or conflicting proposals.
- The [Open WebUI license](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/LICENSE) and applicable dependencies must be evaluated before reusing code or assets. This review is about ideas and tradeoffs.

### 1. Identity, provisioning and authorization are separate layers

| Layer | Open WebUI example | Fit for our platform |
| --- | --- | --- |
| **Authentication** | Password, OIDC/OAuth, LDAP or trusted proxy headers establish a sign-in. | Reuse the host Backstage auth setup and trusted principal resolution (`CD-07`); do not introduce a second product login by default. |
| **Provisioning and membership** | SCIM and sign-in-time sync can create users and update groups. | Establish which customer-owned directory, Catalog ingestion and/or provisioning integration is authoritative; SCIM support in Open WebUI does not imply Backstage or our plugin already provides a SCIM endpoint. |
| **Platform authorization** | Roles, additive feature permissions and per-resource grants. | Integrate typed resource/action permissions with Backstage `PermissionsService`; the deployed policy and each enforcement point still matter. |
| **Downstream authority** | External tool connections may use shared or user credentials. | `CapabilityGateway` and the proposed Token Broker must bind the action to the correct user or explicitly authorized service standing. |
| **Assurance** | Optional instance-wide TOTP, with documented exemptions. | Establish what assurance the IdP enforces and what evidence the platform can actually verify; a principal ID alone does not prove a recent MFA challenge. |

[Backstage's sign-in resolver documentation](https://backstage.io/docs/auth/identity-resolver/) distinguishes provider sign-in from mapping an external identity to a Backstage user reference. Its [permission overview](https://backstage.io/docs/permissions/overview/) makes clear that plugins must integrate permission checks and the deployment supplies a policy. Installing an auth provider or permission backend alone does not automatically protect every custom route, worker, query or downstream service.

**Recommendation.** Define a deployment contract identifying the authentication provider, sign-in resolver, authoritative user and group sources, policy owner, provider grant mechanism and revocation path. The agent plugin should consume trusted host services and expose its own well-defined permissions rather than create a competing user directory or independent RBAC universe. A Backstage Catalog entity is useful identity metadata, but its existence alone is not proof of current employment, authentication, authorization or downstream access.

**Checks:** authenticated user with no workflow permission, service caller attempting a human-only approval, an installed but permissive permission policy, and a downstream system denying access despite a Backstage allow.

### 2. Roles, resource grants and effective access

**What Open WebUI does.** Its [permissions guide](https://docs.openwebui.com/features/authentication-access/rbac/permissions/) describes additive defaults and group permissions: a grant from any group or a parent remains effective even if another group does not grant it. It has no group-level deny override. Its [group guide](https://docs.openwebui.com/features/authentication-access/rbac/groups/) describes inherited membership, per-resource read/write grants and distinctions between owner-created resources and admin-configured connections. The pinned [grant check](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/models/access_grants.py#L561) looks for direct, group or public grants; group inheritance is considered.

The guide says public workspace access means access for signed-in users, while separate chat **open links** can be accessible without sign-in. “Write” on many workspace items includes deleting and managing onward sharing, not merely editing content; channels, calendars and folders differ. Admins generally bypass feature checks, with resource-specific exceptions and configuration. These semantics are useful to examine, not a suggested policy for our platform.

**Our plan.** CD-07 mandates authenticated Backstage identity and fail-closed authorization; `3.4.PL-02` applies gateway checks, and `3.7.PL-06` calls for resource-scoped anti-IDOR controls. The [release notes](../requirements/RELEASE-SCOPE.md#L4794) correctly distinguish a policy decision from each plugin's enforcement.

**Recommendation.**

- Define permission verbs by resource and effect: discover, read, execute, modify, share, administer, approve and inspect audit data need not be equivalent. Bind every decision to tenant, principal, resource and operation; UI visibility is not an enforcement point.
- Model mandatory constraints and policy denials explicitly, regardless of how an underlying RBAC product combines grants. An organization-wide restriction, tenant boundary, kill switch or required approval must not be overridden merely by another group granting a feature.
- If shared resources are supported, distinguish owner, editor, reader and share-manager rights, and define whether a public setting means all users **within a tenant**, all authenticated users of an installation, or something else. Do not equate “public” with anonymous access. SD-01 must settle the tenant boundary.
- Evaluate an effective-access explanation view: direct/inherited membership, relevant grants, resource owner, policy constraints, and denied or unavailable reasons appropriate to the viewer. Open WebUI's admin-only [group preview](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/routers/groups.py#L353) and [user preview](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/routers/users.py#L1161) are useful UX references, but do not assume those previews cover every policy or action.

A preview is a point-in-time explanation, not a reusable authorization token. Restrict its own visibility and avoid leaking private group membership or resource names.

**Checks:** a user belongs to both a granting and a restricted group; a parent group changes; a public resource still has private grants; a reader attempts to share; an administrator accesses another user's sensitive session; and a preview is stale by the time an action is invoked.

### 3. SSO, LDAP and safe identity linking

**What Open WebUI documents.** Its [SSO guide](https://docs.openwebui.com/features/authentication-access/auth/sso/) supports several provider paths and trusted-header authentication. It warns that optional email-based account merging can link local or admin accounts without checking that the provider verified the email. The pinned [OAuth callback](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/utils/oauth.py#L2112) first looks up provider and subject and conditionally falls back to email merging. The [LDAP guide](https://docs.openwebui.com/features/authentication-access/auth/ldap/) warns that synthesizing an email for a directory user can link to an existing account with that address.

**Our plan.** Backstage resolves authenticated users to canonical entity references. The deployment owns its sign-in resolver and integration configuration; our plugin should not infer identity from an email, URL parameter, group name or model-generated text.

**Recommendation.** Prefer a stable, trusted mapping between issuer/provider and immutable subject and the canonical Backstage principal. If email matching is used, follow Backstage's [resolver guidance](https://backstage.io/docs/auth/identity-resolver/): the provider must supply an authoritative verified or trusted immutable address, with appropriate issuer and domain restrictions. Explicitly design account linking, aliases, duplicate and renamed identities, cross-tenant boundaries, and migration from local accounts; never merge privileged accounts merely because an unverified email matches.

Where an authenticating proxy supplies headers, accept them only over a protected, authenticated path from a trusted proxy that strips and replaces client-supplied identity headers. Validate the entire ingress path, including any direct backend routes; document which component verifies the original user and authentication assurance. For LDAP, use an approved encrypted connection with certificate validation and a minimally privileged bind; do not copy plaintext test examples into production. Delegate to the enterprise IdP where feasible rather than assume this platform must implement LDAP directly.

**Checks:** two issuers return the same email, an email is renamed or reassigned, a provider returns an unverified address, a client spoofs a proxy header, and the directory is unreachable. Confirm that none silently creates or links a privileged identity.

### 4. Group sync and SCIM lifecycle

**What Open WebUI documents and implements.** [SCIM](https://docs.openwebui.com/features/authentication-access/auth/scim/) provides user/group provisioning with a dedicated bearer credential. Its supported surface has limitations, including no bulk operations or ETags. It scopes user operations to externally provisioned accounts, treats locally created accounts differently, and documents that SCIM cannot demote or delete a visible admin. For ordinary users, `active: false` maps to the pending role; a SCIM delete removes the user account and its chats and sign-in record. These are different operations with different data consequences. The pinned [SCIM update](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/routers/scim.py#L685) includes the admin guard and maps active state to roles.

Its [LDAP guide](https://docs.openwebui.com/features/authentication-access/auth/ldap/#6-syncing-groups-from-ldap) says group sync occurs at sign-in, can remove manual memberships, leaves existing memberships when the group attribute is absent or empty, and allows sign-in if sync fails. The pinned [LDAP sign-in path](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/routers/auths.py#L641) shows the conditional sync and error logging. The group guide also describes locally maintained parent relationships that grant inherited access to synced members.

**Our plan.** Per-action standing and permission rechecks are proposed in [discovery](../discovery/04-tool-and-capability-registry.md#L609). Neither a Catalog sync nor `PermissionsService` alone establishes how quickly the authoritative directory's changes reach those checks. SD-01 and BD-05 affect the eventual source and enforcement contract.

**Recommendation.**

- Decide whether the host's existing Catalog/IdP integration is sufficient before considering a dedicated SCIM service. If SCIM is needed, specify the actual supported resource schema, operations, IdP interoperability, authentication, authorization, duplicate/out-of-order requests, reconciliation and failure reporting; a “SCIM 2.0” label alone is not an interoperability guarantee.
- Identify an authoritative source for account status and each group relationship. Define how locally managed exceptions and nested groups interact with synced membership; show inherited grants and review the effect of reparenting or deletion. Treat an absent group claim, an empty group list, failed sync and an authoritative removal as distinct states.
- Specify a **freshness and revocation contract**: how changes are detected, maximum tolerated lag by action class, monitoring/reconciliation and what fails closed when the source is stale or unavailable. Near-immediate propagation is a goal to measure, not a guarantee provided by a login-time sync.
- Disable access separately from deleting content. Define treatment of transcripts, memory, artifacts, schedules, audit records and legal holds; deletion or reassignment needs its own retention and privacy policy. Do not rely on SCIM deactivation alone to revoke every local session, provider token or already dispatched operation.
- Protect provisioning credentials as privileged service credentials, scoped to the intended tenant/provider and audited; plan rotation and emergency disablement. A break-glass account must have a separately governed lifecycle, monitoring and tested recovery rather than an undocumented exemption from offboarding.

**Checks:** an IdP removes the last group, omits the group claim, sends a duplicate or out-of-order update, retries during an outage, disables an admin, and deletes a user with retained audit data. Measure actual propagation to all relevant enforcement points.

### 5. MFA and authentication assurance

**What Open WebUI documents.** Its [MFA guide](https://docs.openwebui.com/features/authentication-access/mfa/) describes instance-wide TOTP, one-use recovery codes, rate limits, encryption of authenticator secrets, and fail-start behavior when the configured key cannot decrypt them. It can exempt OAuth or trusted-header sign-ins; the documentation suggests exemptions where the IdP or proxy already enforces a second factor. MFA policy changes sign out sessions, but API keys remain usable without a TOTP code. Recovery is an operator procedure with identity verification and a short-lived recovery token. These are live documented behaviors, not a claim that the pinned revision has been exercised here.

**Our plan.** Backstage authentication and human approval surfaces are planned; SD-13 does not decide the assurance level for each approval. The existing separation-of-duties proposal is not itself proof of MFA.

**Recommendation.** Prefer the organization's IdP for interactive MFA, enrollment, recovery and phishing-resistant methods where supported. Document which sign-in paths actually enforce it, including proxy and local/break-glass paths. Do not infer MFA merely because a user signed in through OIDC: an exemption is safe only when the trusted upstream configuration and, where needed, verifiable assurance information satisfy the organization's policy.

For sensitive approval or administration, evaluate a step-up requirement based on **verified** authentication method/assurance and recency, bound to the approver and action. Determine whether the host identity stack exposes trustworthy claims such as authentication time and assurance, how they are propagated and validated, and what happens when they are unavailable; do not assume Backstage automatically conveys them. Step-up complements, rather than replaces, resource authorization, separation of duties and action-bound approval. Service credentials and API tokens require their own controls; they cannot satisfy a human MFA challenge just because their owner once did.

If the platform ever owns an MFA factor rather than delegating it, it also owns encrypted secret storage, key backup/rotation, replay prevention, distributed rate limiting, clock skew, recovery verification, audit and lockout response. That is a separate product and security decision, not a prerequisite for using the host's MFA.

**Checks:** IdP MFA disabled after an exemption is configured, an old authenticated session attempts a high-risk approval, a stolen API key calls a sensitive endpoint, a recovery attempt is made, and an IdP fails to provide the required assurance evidence.

### 6. API keys, offline access and machine identities

**What Open WebUI documents.** Its [API key guide](https://docs.openwebui.com/features/authentication-access/api-keys/) describes one personal key per account, no automatic expiry, current user permissions checked on requests, and a global rather than per-key route allowlist. It states keys are stored in plaintext and remain valid across sign-out or password changes; some account-security endpoints require a signed-in session. The pinned [authentication path](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/utils/auth.py#L502) checks key enablement and the configured route restriction. Session revocation and key deletion are separate [admin operations](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/routers/users.py#L891).

**Our plan.** CD-07 requires verified human or service identity; `3.4.PL-08` distinguishes standing and brokered credentials. [Backstage offline access](https://backstage.io/docs/auth/offline-access/) is a separate mechanism for clients to refresh Backstage user tokens, not automatically a grant for GitHub or another downstream provider. [Backstage service authentication](https://backstage.io/docs/auth/service-to-service-auth/) also offers service and external caller mechanisms; their restrictions and plugin-level authorization need explicit configuration.

**Recommendation.**

- Prefer short-lived, audience-bound workload/service credentials for unattended integrations where supported, with a distinct principal, owner, purpose and least-privilege policy. Do not model a bot as a human simply to borrow that human's persistent API key. Authenticate webhook origin separately from deciding which service principal may start a workflow.
- If personal or service API keys are actually required, make each credential independently identifiable, scoped, expirable, revocable and auditable; store a non-recoverable verifier where the authentication design permits, show a newly issued secret only once, and support controlled overlap during rotation if the chosen mechanism allows it. These are design requirements to evaluate, not claims about existing Backstage features or a commitment to build a key service.
- Do not use a route allowlist as the only restriction: the same route can address different tenants, resources and actions. Recheck the actor and effective resource permission; restrict human-only security actions and approvals independently. Log credential identity and authorization outcome without logging secrets.
- Define how session logout, Backstage offline-session revocation, key revocation, upstream OAuth disconnection and service credential rotation differ. Backstage's offline-access guide says revocation prevents future refresh but already issued user tokens remain valid until expiry. Decide whether and how stricter standing checks close that window for sensitive operations.

**Checks:** rotate one integration without breaking another, revoke a key while a long run is queued, attempt a human-only approval with a machine credential, and revoke an offline session while an already issued user token is still within its lifetime.

### 7. Long-running workflows and revocation races

**What Open WebUI documents.** Its [roles guide](https://docs.openwebui.com/features/authentication-access/rbac/roles/#when-a-role-change-takes-effect) says role changes close live WebSocket connections and REST calls consult current account state; a role change does not itself revoke the session token. Its sign-out-all-devices operation ends sessions, while the API key guide says keys are separate. Group changes trigger a client refresh; the pinned [refresh helper](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/models/groups.py#L253) logs a failure to refresh connections after the database change. Closing a connection is not the same as proving every already-started external effect has stopped.

**Our plan.** `3.2.PL-17` proposes a durable reauthentication pause and no broader-credential fallback; [mid-run discovery](../discovery/02-durable-execution-engine.md#L585) differentiates a recoverable provider-grant expiry from a disabled user or revoked platform permission. There is a wording tension: `3.2.PL-17` broadly says delegated access “expires or is revoked” pauses, while the discovery state machine calls for termination on user offboarding or platform RBAC revocation. BD-05 should reconcile exact state transitions rather than treat all revocations as equivalent.

**Recommendation.** Define separate handling for:

| Change | Suggested behavior to evaluate |
| --- | --- |
| Provider grant expires or needs re-consent, but the principal remains eligible | Pause the affected work; resume only after the same authorized principal reconnects the intended provider account and current policy is rechecked. |
| Principal disabled, tenant access removed or required platform permission revoked | Deny subsequent protected operations; cancel or invalidate pending approvals and transition the run according to the final BD-05 policy. Reauthentication must not restore authority that is still denied. |
| Human signs out or an interactive session expires | Define separately whether already authorized unattended work may continue. Do not silently interpret ordinary logout as either permanent authorization or universal cancellation. |
| Service-owned schedule loses its owner, approval or service permission | Pause/disable or reassign only under explicit governance; do not substitute another identity silently. |
| An external call is already in flight | Attempt cancellation where supported, but report a possible committed or unknown outcome and reconcile before retry. Access revocation cannot retroactively undo a completed side effect. |

Carry opaque run/principal/grant references rather than raw credentials in Temporal history. At each privileged boundary, resolve the trusted run binding and current authorization before obtaining credentials. Define the maximum stale window and what to do when standing cannot be determined. Consider short-lived downstream credentials and revocation events as complementary controls, not proof that all remote systems stop instantly.

**Checks:** remove group access while a run waits for approval, disable the initiator after a tool call is sent, sign out a browser while a separately authorized schedule runs, and reconnect the wrong provider account. Verify actual downstream effects, pending approvals, stream visibility and audit outcomes.

### 8. Sessions, sharing, streams and derived data

**What Open WebUI documents.** Its [groups guide](https://docs.openwebui.com/features/authentication-access/rbac/groups/) makes group inheritance affect both feature permissions and access to shared resources. Changes can refresh connected clients, while a public grant and explicit access-list entries can coexist. This makes an effective-access preview helpful, but also makes a group or sharing change potentially broader than a single UI setting.

**Our plan.** `3.6.PL-02` requires authenticated resource-scoped stream access; `3.6.PL-19` rechecks access when listing, reopening or continuing sessions. The [cross-surface proposal](../discovery/06-backstage-control-plane.md#L197) says prior participation or read visibility does not authorize a new action.

**Recommendation.** Authorize session list, transcript read, stream replay and live subscription, artifact download, follow-up, steering, cancellation and approval separately. Define how permission changes reach open SSE connections: reauthorize at suitable boundaries, invalidate or close subscriptions on a reliable change signal where available, and bound any stale period. Reconnection or possession of a run ID is not a grant. For shared sessions, treat each recipient's access and data provenance separately; a user who can see an agent's answer does not automatically gain access to all sources, credentials or private artifacts used to produce it.

Define whether summaries, embeddings, cached tool results, exported reports and notifications inherit source restrictions or require separate policy. Revoking source access cannot erase data already seen or copied by a recipient; document retention, notification and deletion limitations rather than promising retroactive secrecy.

**Checks:** remove a participant while their stream is open, reconnect with a stored event ID, follow a shared artifact link after source access is revoked, and use a session on another surface with different group membership.

### 9. Administration, audit and operational recovery

**What Open WebUI documents.** The [roles guide](https://docs.openwebui.com/features/authentication-access/rbac/roles/) describes a powerful admin role and initial administrator bootstrap; some UI privacy settings do not prevent an admin with backend access from reaching the data. Its MFA and API-key guides document separate security events and recovery procedures. The SCIM admin exception protects against accidental lockout but also means a normal directory disable is not sufficient to remove that administrator's authority.

**Our plan.** `3.7.PL-05` proposes an append-only audit sink, `3.7.PL-07` separation of duties, and `3.6.PL-09.2` administrative kill switches and break-glass controls.

**Recommendation.** Separate routine platform administration, identity/provisioning administration, access-policy changes, credential management, approval and sensitive transcript access wherever deployment policy requires it. Record the authenticated actor, target, action, tenant, credential class, policy decision, reason and outcome without storing tokens or unnecessary personal content. Document which records are retained on deprovisioning.

Define a controlled bootstrap and break-glass path with a named owner, strong authentication, time bounds, independent notification and periodic tests. Restrict an admin's ability to grant themselves access or approve their own consequential action where required; an admin UI hiding content is not a substitute for backend and storage controls. Reconcile change notifications and audit entries across replicas, and monitor failed provisioning, stale membership, revoked grants and stuck reauthentication.

**Checks:** lost IdP access, stale group sync, recovery from an incorrect policy update, admin offboarding, audit-service failure and an administrator attempting self-approval. Verify recovery does not introduce an unaudited permanent bypass.

### 10. Suggested decisions and acceptance scenarios

| Decision or evaluation | Related direction | What remains to decide |
| --- | --- | --- |
| Identity and tenant mapping | CD-07, SD-01, BD-05 | Trusted sign-in resolver, tenant boundaries, authoritative standing/group sources, freshness and the effect of identity-source outages. |
| Provisioning | Host Backstage/IdP integration | Whether existing directory/Catalog ingestion suffices or SCIM is needed; ownership, supported operations and deactivate-versus-delete semantics. |
| Human assurance | `3.6.PL-03`, SD-13 | Which approvals or admin operations require recent verified MFA/step-up and whether the host supplies usable assurance evidence. |
| Programmatic and service access | CD-07, `3.4.PL-08` | Supported credential types, scoped machine identities, revocation, human-only actions and audit. |
| Long-running user authority | `3.2.PL-17`, SD-08, BD-05 | Reconcile grant-expiry pause versus platform-access revocation; define freshness, in-flight outcomes and approved continuation rules. |
| Access UX and sharing | `3.6.PL-02`, `3.6.PL-19`, `3.7.PL-06` | Whether to provide effective-access previews and shared-resource management; specify tenant, inheritance and live-stream behavior. |

**Deprovisioning scenario:** a user starts a run that waits for human approval and has an open event stream, an offline client and a downstream provider grant. The IdP disables the user while directory sync is delayed. Verify the documented stale-window behavior, deny or stop new privileged actions once standing is known, invalidate applicable approvals and subscriptions, separately revoke supported credentials, and retain required audit evidence. If an external write was already sent, reconcile its actual outcome instead of asserting it was undone.

**Provisioning and approval scenario:** a user is removed from the last directory group, then an empty group list, a delayed update and a duplicate event arrive. A different reviewer attempts to approve a production action with an old session. Verify authoritative membership reconciliation, no cross-tenant access, current resource authorization, separation of duties and the chosen assurance/reauthentication policy.

---

## Pass 9: Administration

### Executive summary

Open WebUI's [administration area](https://docs.openwebui.com/features/administration/) combines analytics, model evaluation, announcements, interface defaults and webhooks. It is a useful reference for an operator experience, but these features serve different audiences and have different reliability and privacy requirements. Our planned platform already has important pieces; copying a single admin panel would not settle how they fit together.

1. **Measure provider calls, not just saved answers.** Open WebUI's message-based analytics is useful for adoption and session inspection, but misses some calls. Our proposed usage ledger and run budgets need complete attempt-level attribution, including background work, retries and unknown usage.
2. **Separate preference feedback from evidence of workflow quality.** Blind model routing and Elo leaderboards can help explore subjective preferences; they are not a controlled, safe agent comparison or a release gate. Our offline evaluation proposal is broader; online evaluation remains undecided.
3. **Distinguish operator health, usage reporting and sensitive inspection.** Fleet health, cost reporting, model comparisons and transcript/trace access need different permissions and retention. A dashboard is a read surface, not an audit log or execution authority.
4. **Treat announcements, interface defaults and policy as different mechanisms.** A dismissible banner is not proof of acknowledgment; a user's UI preference must never override an enforced security policy.
5. **Treat outbound delivery and inbound triggers as separate integrations.** Admin event hooks, personal notifications and channel ingress have different recipients, credentials, trust boundaries and delivery semantics. Reuse Backstage notifications where appropriate, without assuming notification delivery is durable or authorizes an action.

These are **recommendations and questions**, not new launch decisions. This pass uses the pinned Open WebUI revision and review limits stated in Pass 1; live documentation is identified separately. It is a source review, not a deployment, statistical benchmark or security audit. It does not choose an observability vendor or alter SD-01, SD-04, SD-12, SD-14, SD-20 or SD-21.

### 1. Analytics: define the population and the unit of measurement

**What Open WebUI does.** Its [analytics guide](https://docs.openwebui.com/features/administration/analytics/) describes an admin dashboard with time and group filters, assistant-response counts, tokens, model and user tables, and an optional session drill-down. It also describes a separate personal usage view. The [analytics router](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/routers/analytics.py#L64) requires admin access for aggregate endpoints and an additional admin-chat-access setting for message inspection. The [message aggregation](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/models/chat_messages.py#L639) counts saved assistant messages; its group filter queries group membership at report time.

The guide says token figures come from provider-reported usage on **saved assistant messages**. Saved automation and delegated chats can be counted, but stateless completions without the relevant chat identifiers and model replies in channels are outside those analytics totals. Missing or partial provider usage is possible. Its session view marks missing or partial token records, while the [per-model aggregation](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/models/chat_messages.py#L739) sums saved non-null usage and coalesces aggregate sums. The guide describes multiplying counts by provider rates to **estimate** cost; it does not establish a reconciled billing ledger.

**Our plan.** `3.6.PL-10` proposes an authorized usage/cost read API, `3.7.PL-08` query-time pricing, `3.7.PL-09` unknown-aware budgets, and `3.6.PL-09.1` fleet and background-job health. The proposed [usage read surface](../discovery/06-backstage-control-plane.md#L5) already supports workflow, node, model, ownership and time dimensions. These are plans, not proof of complete metering or a particular dashboard implementation.

**Recommendation.**

- Define separate metrics for submitted turns, saved responses, model-call attempts, successful/failed/cancelled calls, tool calls and runs. A single answer can make several model calls, while a failed or stateless call can incur cost without a saved answer.
- Attribute each billable attempt to tenant, run/session where applicable, workflow revision, node, model/provider, principal or service owner, task purpose and attempt identity. Include background work, child runs, evaluations, retries and provider-side failures as far as the integration can observe them. Prevent double counting repeated streamed usage or retried persistence; do not assume a retry was free.
- Carry **known, partial and unknown** coverage through aggregation and the UI: show observed totals and counts of missing/partial attempts, not an apparently complete zero. Explain data lag, sources, retention, time zone and what is excluded. Make budget decisions against a defined unknown-usage policy, not a dashboard total.
- Decide whether team reporting uses ownership at the time of the call or current membership, and label it. A current-group filter can move historical activity between teams after a membership change; a group is also not necessarily a billing cost center. Reconcile attribution and adjustments rather than silently rewriting financial history.
- Provide role-appropriate aggregate, personal, operator and drill-down views. Enforce access on the API and each linked resource; filtering to a team is not authorization. Consider small-group inference, exports, query limits and whether individual rankings are appropriate before displaying employee activity.

**Checks:** a multi-call response, a stateless call, a failed retry that may be billable, an unknown provider usage record, a repeated usage chunk, a background job and a user moving teams. Confirm the report's total, coverage and attribution explain each case.

### 2. Pricing, background work and budget truth

**What Open WebUI documents.** Its [task-model guide](https://docs.openwebui.com/features/administration/task-models/) describes separate background calls for titles, tags, autocomplete, query rewriting and compaction. It says these calls do not run Filter Functions, and a missing configured task model can fall back to the chat model; a configured model the user cannot read can instead cause task failures. Those are documented Open WebUI behaviors, not recommended platform defaults. The guide also warns that setting any task-model parameter replaces the built-in title output limit unless a limit is supplied explicitly.

**Our plan.** `3.3.PL-03/04` and `3.2.PL-14` propose per-node metering, durable budgets and rate-card estimates; [discovery](../discovery/07-nfrs-security-observability.md#L53) includes background-task attribution. The [capability map](../requirements/RELEASE-SCOPE.md#L2565) already cautions that streaming cutoff is approximate, costs are estimates, and currency and historical rates need explicit treatment. A separate discovery passage calls rate-card results “exact”; provider invoices and unreported usage make that stronger claim unsafe.

**Recommendation.** Make background purpose, model selection, data sent, authorization, redaction, egress and budget visible in the same governance path as foreground calls. A cheaper model is not automatically an approved destination for the data, and an unavailable auxiliary model must not silently fall back to an unapproved or more expensive one. Make optional background features independently controllable and surface degraded results.

For financial reporting, retain raw usage with units, model/provider and the relevant pricing context. Where a rate is available, show the estimate, currency, rate-card version/effective period and calculation basis; distinguish historical-rate estimates, deliberate repricing and provider invoices. Account for provider-specific cached input, reasoning, multimodal, tool or other charges when supported, rather than assuming input/output token prices explain every bill. Missing price, missing usage, stale exchange rates and unsupported pricing remain explicit unknowns. Provider reconciliation, credits, discounts and infrastructure costs may require separate records.

**Checks:** change a rate after a run, receive partial usage, switch task models, deny access to the configured model, cancel a stream after provider billing has begun, and compare the estimated cost with an invoice. Verify that neither an estimate nor a mid-stream cutoff is represented as an exact bill or zero-overshoot guarantee.

### 3. Feedback, blind routing and Elo

**What Open WebUI does.** Its [evaluation guide](https://docs.openwebui.com/features/administration/evaluation/) describes thumbs-up/down feedback, a random router that hides the selected model until the rating is opened, and an admin leaderboard. Randomly routing a single response is **blind assignment**, not by itself a paired A/B comparison. Leaderboard scoring needs sibling responses, such as a regeneration or side-by-side answer. The guide says one rating treats each sibling as the opposing outcome; a same-model sibling changes win/loss counts even though its rating nets to zero.

The pinned [Elo calculation](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/routers/evaluations.py#L57) starts models at 1000, uses K=32, and updates for each sibling model. The same [leaderboard endpoint](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/routers/evaluations.py#L193) can weight results by semantic similarity to feedback tags; the [feedback query](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/models/feedbacks.py#L310) fetches feedback without an explicit ordering. These rankings reflect the feedback and comparison procedure, not an objective model-quality score. The source does not establish a statistically controlled experiment or confidence interval.

**Our plan.** `3.7.PL-16` proposes offline golden datasets and trajectory evaluation; [per-turn feedback](../discovery/06-backstage-control-plane.md#L525) is also proposed. Online evaluation and developer-trust KPIs are unresolved under SD-20; staged releases are under SD-21. Pass 1 already discusses side-by-side agent safety. Neither a thumbs-up nor an Elo score substitutes for deterministic policy checks or evidence of a correct external outcome.

**Recommendation.**

- Keep ordinary satisfaction feedback, blinded preference experiments, offline regression suites and live outcome metrics distinct. A rating without a valid alternative is still useful feedback, but should not be fabricated into a pairwise win.
- If evaluating comparisons, predefine the task population, assignment, unit of comparison, eligibility, exposure, rubric, sample size and analysis. Record candidate and actual provider/model revisions, prompt and tool configuration, context, timing and outcome. Balance order and presentation; blind identities until the specified point, while still disclosing material data destinations when required.
- Require genuinely comparable, authorized inputs and make differing tool observations, partial failures and provider constraints visible. For agentic comparisons, prefer read-only fixtures or isolated mocks; separately govern any live side effects and count **both** branches' cost. A random router alone does not provide equivalent context or safe execution.
- Show comparison counts, cohort, time window, uncertainty and excluded/incomplete cases alongside any score. Consider self-comparisons, duplicate votes, multiple siblings, feedback changes, selection bias, changing model aliases and order-dependent updates. Do not rank or trigger rollout from a small, biased sample; use independent outcome and safety criteria.
- Topic search or similarity weighting can aid exploration, but disclose the weighting and whether it was available; absent tags or an embedding failure must not look like a validated topic-specific ranking. Do not make a release decision from an opaque fallback.

**Checks:** one rated answer with no sibling, same-model regeneration, three alternatives, two conflicting ratings, an untagged prompt, a failed candidate, a provider alias change and a tool proposing a write in each branch. Verify exactly what is scored and what is safe to execute.

### 4. Feedback snapshots, review and reuse

**What Open WebUI does.** Its evaluation guide says a rating captures a chat snapshot for possible future fine-tuning, with that use still under development. The pinned [feedback handler](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/src/lib/components/chat/Messages/ResponseMessage.svelte#L520) fetches the chat and sends it in the feedback snapshot along with model and sibling metadata. This can create a separately retained copy; the guide's future-training language does not prove that training is implemented or authorized.

**Our plan.** `3.7.PL-17` proposes retention and purge; offline evals use curated datasets. The [discovery eval loop](../discovery/07-nfrs-security-observability.md#L84) proposes promoting scrubbed production failures, while online evaluation remains under SD-20 and regulated-data posture under SD-14.

**Recommendation.** A thumbs rating should not silently grant permission to copy a whole transcript, send it to an external judge, share it across tenants or use it for training. Decide separately whether to store minimal feedback with an authorized run reference, preserve a snapshot for a specific purpose, or promote an approved, redacted case into a versioned evaluation dataset. Show who can inspect it and why; apply data classification, consent or other applicable governance, retention, deletion/legal-hold and provenance rules to every derivative. A link to a run requires authorization when opened; a copy needs its own lifecycle and access controls.

If a later deletion or access revocation affects a snapshot or dataset, define propagation, reviewer notification and any legal-hold exception; avoid promising that a redaction filter alone guarantees safe training data. Audit export and promotion. Track dataset versions and evaluation dependencies so a removed case or corrected label is reflected in future reports.

**Checks:** rate a chat containing restricted attachments, remove access after feedback, request deletion, promote a case with secrets, and attempt an export from another tenant. Verify each stored copy and external destination, not just the original transcript.

### 5. Announcements and operational communication

**What Open WebUI does.** The detailed [banner guide](https://docs.openwebui.com/features/administration/banners/) narrows the administration overview's “system-wide” description: banners appear on the **new-chat screen**, not every page, for user/admin accounts. The [banner endpoint](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/routers/configs.py#L910) lets an admin update the configured list. The [client](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/src/lib/components/chat/Navbar.svelte#L294) stores remembered dismissal by ID in browser local storage; otherwise it closes for the current page load. The guide says `timestamp` does not schedule display and `title` is not shown. Banner content supports sanitized Markdown/HTML and images.

**Our plan.** Fleet/job health and break-glass surfaces are proposed in `3.6.PL-09.1/09.2`; [notification delivery](../discovery/07-nfrs-security-observability.md#L819) and Markdown hardening (`3.6.PL-15`) are separate concerns. An incident notice is not itself a kill switch, and this pass does not assume a global announcement feature is already committed.

**Recommendation.** Evaluate whether the host Backstage app's existing announcement or notification mechanisms meet the need before building a platform-specific banner. If needed, specify audience/tenant, placement across surfaces, severity, localized text, accessible presentation, start/end time, owner, revision, safe links, audit and removal. Show actual service state separately from a manually authored message.

Define dismissible, temporarily hidden and **acknowledgment-required** notices separately. A browser-local dismissal cannot prove a named user received or acknowledged a policy; if acknowledgment is required, govern a server-side, version-bound receipt and its retention separately. Apply the same reviewed Markdown/link/image and CSP policy to admin-authored banners as other rendered content; privileged authorship does not make automatic external image loads harmless. Do not send sensitive incident details to broader audiences.

**Checks:** update an already-dismissed incident, open a different device or page, expire a notice, render an untrusted external image/link, and require acknowledgment during an outage. Confirm the intended audience can see the right notice without implying an unrecorded acknowledgment.

### 6. Interface defaults versus enforceable policy

**What Open WebUI does.** The [interface-defaults guide](https://docs.openwebui.com/features/administration/interface-defaults/) describes precedence as a user's override, then instance default, then built-in value. Untouched options continue following later default changes; when settings are saved, choices matching the current default can be released back to inheritance. The [settings merge](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/routers/users.py#L60) recursively combines defaults and user settings. The guide says environment-supplied defaults can reach beyond the interface editor, including personal system prompts and parameters; some interface options also affect artifact preview behavior.

**Our plan.** `3.6.PL-11` proposes typed operator configuration and a mandatory security floor. [Dynamic policy notes](../discovery/06-backstage-control-plane.md#L1144) propose centrally governed restrictions, but configuration mechanism and behavior are not established merely by a discovery example.

**Recommendation.**

- Separate **presentation preferences** (for example layout) from **security policy** (for example allowed providers, egress, sandbox and approval rules). User preferences may choose among permitted options; the backend must enforce mandatory policy regardless of a UI default or client-supplied value.
- If inheritable defaults are provided, show whether each effective value is inherited, user-selected or locked by policy, with an explicit reset-to-inherited action. Specify nested merges, absence versus explicit false/null, setting version changes, and what happens when an administrator later changes a default. Do not silently overwrite an intentional user choice.
- Validate allowed keys and values server-side; make configuration ownership, source precedence, rollout, rollback and replica consistency explicit. Decide how changes interact with in-flight runs: a visual preference can update immediately, while security restrictions may need current enforcement rather than an old UI snapshot. Do not allow arbitrary defaults to introduce unreviewed system prompts, bypass redaction or weaken sandbox constraints.
- Use host localization and accessible settings patterns; a translated label or hidden control is not a permission check. Review privacy-sensitive settings and external URLs separately from cosmetic defaults.

**Checks:** a user explicitly chooses the former default, an admin changes a nested default, a client submits a forbidden provider or unsafe preview flag, an invalid configuration is deployed, and replicas receive updates at different times. Verify the effective value and enforcement source.

### 7. Event webhooks, personal notifications and inbound integrations

**What Open WebUI does.** Its [webhook guide](https://docs.openwebui.com/features/administration/webhooks/) distinguishes admin-configured outbound event webhooks, user notification targets and incoming channel webhooks. Event subscriptions can filter event types and user/group audiences; a form signup produces both `user.created` and `auth.signup`, so subscribing to both can produce two related notifications. User webhooks are disabled by default and also require the applicable feature permission. Channel webhook URLs contain a bearer token; their display name is an attribution label, not a verified human identity.

The pinned [event dispatch](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/events.py#L1105) schedules outbound delivery as an asynchronous task and sends matching hooks sequentially in that path. The [HTTP sender](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/utils/webhook.py#L30) validates destination URLs, uses an SSRF-safe session, returns success/failure and logs errors. This inspected path does not establish a durable delivery queue, replay, ordering or exactly-once receipt. Event sanitization removes sensitive-key fields and truncates long strings ([sanitizer](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/events.py#L1028)); that is not proof that arbitrary event text is free of sensitive data.

**Our plan.** `3.6.PL-18` covers authenticated **inbound** event triggers and provenance, and [approval notifications](../discovery/06-backstage-control-plane.md#L324) propose Backstage Notifications with optional integrations. [Notification egress](../discovery/07-nfrs-security-observability.md#L819) proposes scrubbing and audit. SD-04 leaves launch channels open. None of these alone establishes a general-purpose outbound webhook subscription product.

**Recommendation.**

| Integration | Purpose and boundary to evaluate |
| --- | --- |
| Operator event subscription | Send a minimal, versioned event envelope to an approved external integration. Filter by tenant, event and destination; audit subscription changes and actual delivery outcomes. |
| Personal run notification | Notify an authorized recipient that a run completed, failed or needs attention. Prefer a minimal message and an authenticated deep link; define opt-in, urgency, grouping and quiet hours. |
| Inbound trigger or callback | Authenticate the external caller, validate signature/token and replay controls, resolve a scoped service principal and authorize the specific workflow or waiting gate. Treat payload content as untrusted. |
| Interactive external action | Authenticate the responder and recheck current resource authority, approval policy, action binding and idempotency at the platform endpoint. Possessing or clicking a notification does not authorize an approval. |

Use the host's notification infrastructure where it meets the requirement; determine actual persistence, channel support, fan-out and failure semantics rather than assuming them. If reliable outbound events are required, specify a durable handoff/outbox or equivalent, per-destination retry/backoff, bounded retention, dead-letter/replay and operator visibility. Give each event a stable ID and schema version; consumers must deduplicate. A timeout after a receiver commits is an **unknown outcome** and retries can duplicate delivery; exactly-once delivery must not be promised. Specify ordering only where it can be enforced.

Protect destination credentials, redact URLs and tokens from logs, restrict destination creation and outbound network access, validate redirects and DNS/connection targets against egress policy, and restrict payloads by destination and classification. Sign outbound events where supported and document key rotation and verification; do not assume all third-party notification endpoints can verify a platform signature. For inbound hooks, use narrowly scoped identities and provider-specific authentication/replay protection; a channel posting token is not sufficient authority to run an agent with broad privileges.

**Checks:** endpoint returns an error or times out after accepting an event, a worker crashes before dispatch, DNS changes to a private address, a subscriber loses access, two related signup events arrive, and a forged callback tries to approve a run. Verify delivery status, deduplication, egress restrictions and independent authorization.

### 8. Suggested decisions and acceptance scenarios

| Decision or evaluation | Existing direction | What remains to decide |
| --- | --- | --- |
| Usage reporting and privacy | `3.6.PL-10`, `3.7.PL-08/09` | Metric definitions, attempt coverage, historical team attribution, completeness indicators and permission-scoped dashboard/drill-down. |
| Cost and budgets | `3.3.PL-03/04`, `3.2.PL-14` | Rate-card history and currency, provider reconciliation, unreported usage, background work and approximate cutoff behavior. |
| Feedback and model comparisons | `3.7.PL-16`, SD-20, SD-21 | Whether blinded online comparisons or leaderboards are wanted; study design, safe execution, evidence and rollout criteria. |
| Feedback data lifecycle | `3.7.PL-17`, SD-14, SD-20 | Whether snapshots are necessary; review/export/training purposes, access, retention, deletion and dataset promotion. |
| Communications and defaults | `3.6.PL-09.1/09.2`, `3.6.PL-11/15` | Reuse host facilities or add platform UX; announcement audience and acknowledgment, preference inheritance and mandatory policy boundaries. |
| Notifications and integrations | `3.6.PL-18`, SD-04 | Which outbound channels/subscriptions are in scope; reliability and failure contracts, destination governance and inbound identity. |
| Trace destination | `3.7.PL-10`, SD-12 | Which authorized drill-downs live in Backstage versus an optional or required external observability tool. |

**Metering scenario:** a scheduled workflow generates an answer using two model calls, retries a third call after a timeout, and performs a background compaction. One provider omits usage and the user's team changes before the report is viewed. Verify per-attempt attribution, known versus unknown coverage, durable budget behavior, and the selected historical-team and pricing semantics.

**Evaluation and notification scenario:** two candidate models receive a sensitive task in a blinded comparison; one proposes a production write and the other fails. A reviewer gives feedback, an operator sends a completion event, and the receiver times out after accepting it. Verify no unapproved duplicate side effects, explicit comparison exclusions and cost, governed feedback data, retry/deduplication behavior and reauthorization when opening the run.

---

## Pass 10: Deploy Anywhere - Distributed Coordination

### Executive summary

This pass focuses on **multi-instance coordination, shared state, failure recovery and observability**, not installation recipes. Open WebUI and our platform have different execution models: Open WebUI's documented scaling pattern combines shared databases, file storage and Redis with application replicas; our proposed Backstage control plane delegates durable execution to **Temporal**, with separately planned product stores, workers and capability enforcement.

The most useful lessons are:

1. **“Stateless replicas” is not a complete architecture.** Inventory every stateful dependency, its authority and its failure behavior; a shared database does not automatically share files, vector indexes, live connections or local caches.
2. **Live fan-out is not durable execution or replay.** Open WebUI uses Redis for both cross-replica live messages and temporary in-progress response state. Our SSE reconnect contract needs retained, authorized event history and a race-free replay-to-live boundary, independently of any fan-out mechanism.
3. **A distributed claim or lease does not make an external side effect exactly once.** Open WebUI's scheduler illustrates database claiming; our existing Temporal, operation-ledger and idempotency proposals address different parts of recovery. Leases also need enforcement against stale owners where strong exclusion matters.
4. **Shared object storage still leaves local and cross-store state.** Check scratch-disk capacity, secret cleanup, object/metadata consistency, deletion and coordinated restore, not just whether every replica can reach a bucket.
5. **Treat deployment compatibility as a contract.** Migrations, workflow replay, stream formats, cached policy and credentials can each have different mixed-version behavior. Open WebUI documents limitations on schema-changing rolling upgrades; our own upgrade guarantees must be designed and tested.
6. **OTel is a transport and instrumentation standard, not a complete trace or audit guarantee.** The inspected Open WebUI hooks illustrate both useful infrastructure spans and potential sensitive-data exposure. Our standard OTel/W3C direction remains vendor-neutral; Langfuse's launch role remains open.

These are **recommendations and questions**, not launch decisions or claims that our planned behavior is already implemented. This targeted review uses the pinned Open WebUI revision and limitations stated in Pass 1; live documentation may differ. No deployment, failover test, load test or security audit was performed. SD-01, SD-02, SD-12, SD-14, BD-02, BD-04, BD-05 and BD-06 remain as recorded in the capability map.

### 1. Inventory state and distinguish deployment planes

**What Open WebUI documents.** Its [scaling guide](https://docs.openwebui.com/getting-started/advanced-topics/scaling/) describes PostgreSQL, a client-server vector database, shared file storage and Redis before adding replicas. The [multi-replica guide](https://docs.openwebui.com/troubleshooting/multi-replica/) documents missing-file, stale model-list and concurrent embedded-vector-store failure modes. These are Open WebUI's requirements, not universal requirements for every Backstage installation. A single shared object store does not replace its application database or vector store.

**Our plan.** CD-04 chooses Temporal for durable execution. `3.2.PL-12` makes Temporal authoritative for workflow progression and SQL run projections reconcilable; `3.5.PL-01` proposes separate session, run, checkpoint, artifact and audit contracts. Worker placement remains open under SD-02 / BD-04; state ownership and checkpoint authority remain open under BD-02. The user's selection of Mem0 still applies despite older SD-03 wording.

**Recommendation.** Before declaring a topology horizontally scalable, document each plane's write authority, deployment owner, availability dependency and restore/reconciliation path:

| State or function | Proposed role and boundary |
| --- | --- |
| Backstage API and stream replicas | Authenticate, authorize and serve requests; connection-local buffers are not durable run state. They can scale separately from workers if the selected topology permits. |
| Temporal service and task queues | Execution history, workflow state, timers and dispatch. Temporal service persistence and availability must be planned separately from the Backstage plugin database. |
| Worker processes | Execute workflow tasks and Activities; local tasks, credentials and scratch files are not durable authority. Different queues/pools are a topology option, not an already-settled launch shape. |
| SQL product records | Sessions, run projections, approval/operation records and artifact metadata according to their eventual contracts. Some records are authoritative product data, not automatically rebuildable from Temporal. |
| Artifacts and uploads | Shared, access-controlled content store plus metadata, checksums and lifecycle; a URI alone is not proof the bytes exist or the caller can read them. |
| Mem0 and retrieval | Memory and document truth, vector indexes, embeddings and re-indexing responsibilities must follow the selected Mem0/provider contracts; do not assume every Mem0 record can be reconstructed from a proposed SQL table without verifying it. |
| Redis or another coordination service, if selected | Explicitly separate disposable caches, live fan-out, leases, rate limits and retained streams by correctness and durability needs. A cache outage must not silently become authorization or workflow authority. |
| Audit and telemetry | Audit has its own integrity and retention contract. Traces, metrics and logs are diagnostic signals, not substitutes for audit or workflow history. |

Specify supported single-instance/development versus production configurations and fail startup or readiness for incompatible combinations. Scale API replicas, workers and dependencies independently only within measured capacity; more replicas can increase database, vector-store and provider load. Do not copy Open WebUI's exact database or Redis requirements into our product without validating the chosen adapters.

**Checks:** route a request to a different API replica, replace the originating worker, remove a local cache, and restart each dependency separately. For each, identify what remains available, what becomes stale or unavailable, and which authoritative data can actually be recovered.

### 2. Live fan-out, reconnect and cancellation are separate

**What Open WebUI does.** Its [scaling guide](https://docs.openwebui.com/getting-started/advanced-topics/scaling/#step-2-add-redis) assigns Redis separate roles for cross-instance task commands and WebSocket delivery. The pinned [socket setup](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/socket/main.py#L104) selects a Redis manager or in-process state. The [task listener](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/tasks.py#L31) receives stop commands through Redis Pub/Sub and cancels a matching local task. The [response stream code](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/tasks.py#L205) stores a temporary snapshot and deltas in Redis with a configurable TTL; task cleanup removes this transient state. This is not evidence of a durable, complete run-event log.

For fan-out efficiency, the [per-room manager](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/socket/redis_room_channels.py#L10) subscribes replicas to rooms with local members and waits for Redis to confirm subscriptions. The guide warns that changing room-channel mode across only part of the fleet loses cross-mode updates. Its sticky-session guidance concerns its Socket.IO deployment; it does not automatically prove our SSE path is correct.

**Our plan.** `3.6.PL-02` proposes authorized SSE with `Last-Event-ID`; the [BD-06 discussion](../requirements/RELEASE-SCOPE.md#L7993) already identifies retained events, cursors, authorization, duplicate delivery and the snapshot-to-live race. Temporal remains the lifecycle authority; a stream or UI acknowledgment is not an approval or a completed cancellation.

**Recommendation.**

- Define a persisted event or snapshot-plus-cursor contract before choosing Redis Pub/Sub, Redis Streams, SQL or another delivery mechanism. Pub/Sub can signal “new data available,” but a disconnected subscriber cannot replay missed messages from Pub/Sub alone. A retained stream also needs explicit persistence, retention and recovery guarantees; its name alone does not provide them.
- On reconnect to **any** API replica, reauthenticate, reauthorize the run, obtain a snapshot/cursor with a defined consistency boundary, replay retained events and attach to live delivery without a gap. Specify deduplication, parallel node/attempt identifiers, filtering and cursor advancement, expiration and an explicit resync response when retention has elapsed.
- Separate critical lifecycle/approval/terminal events from ephemeral token deltas. State what survives a worker crash and what cannot be reconstructed if it was never committed. Do not claim gapless recovery merely because Temporal can resume the workflow.
- Make stop an authenticated, idempotent request to the durable execution authority; distinguish accepted, cancellation in progress and actual terminal outcome. A lost live signal, a client disconnect or cancelling an Activity does not prove a remote operation was undone.
- Bound subscriber buffers, event sizes, replay windows and per-tenant concurrency. A slow viewer must not block workflow progress or exhaust replica memory. Consider per-run or per-tenant routing only after measuring fan-out, subscription churn and broker limits; room membership is not authorization.

**Checks:** publish during the replay/live handoff; reconnect to a different replica; drop Redis Pub/Sub while the run continues; expire the cursor; revoke access during streaming; kill a worker mid-token; and cancel while an external write is in flight. Verify observed events, explicit gaps, authorization and the actual operation outcome.

### 3. Shared coordination, claims and stale owners

**What Open WebUI does.** The pinned [scheduler loop](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/utils/automations.py#L90) runs on every instance; the [automation claim](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/models/automations.py#L418) uses PostgreSQL `FOR UPDATE SKIP LOCKED` and advances the next scheduled time before handing claimed work to in-process tasks. This coordinates claimers, but the inspected handoff has a potential crash window after the claim commits and before execution; it does not establish durable execution of every claimed occurrence.

The pinned [Redis lock](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/socket/utils.py#L27) uses a unique owner value, expiry and owner-checked renewal/release. Those checks prevent one owner from deleting another owner's lock, but an expired lease by itself does not prevent a paused former owner from later writing to an external system.

**Our plan.** [Single-scheduler discipline](../discovery/02-durable-execution-engine.md#L134) proposes Temporal schedules and task queues rather than another fleet scheduler. `3.2.PL-10`, `3.4.PL-07` and the [operation-ledger discussion](../requirements/RELEASE-SCOPE.md#L1630) already distinguish durable intent, provider idempotency and uncertain external outcomes. Discovery also proposes resource leases and fencing, but parallel-goal leases are recommended outside the first slice in the capability map.

**Recommendation.**

- Use Temporal's durable scheduling and Activity retry model for workflow work rather than duplicating Open WebUI's in-process scheduler. Still define schedule overlap, catch-up, occurrence identity and idempotent dispatch; durable scheduling is not exactly-once execution of a remote effect.
- Assign stable logical operation IDs and persist intent/outcome where required. For a crash after a provider commits but before the result is recorded, use provider-supported idempotency or query/reconciliation; otherwise surface an unknown outcome and escalate rather than retry blindly.
- If cross-run resource leases are introduced, define resource scope, ownership, expiry, renewal, loss behavior, lock ordering and recovery. A fencing token helps only when the protected resource or a trusted intermediary **checks a monotonically ordered token** and rejects stale owners. If the external provider cannot enforce fencing, explicitly use its conditional writes/version checks, idempotency and reconciliation where available; do not claim perfect exclusion.
- Treat token-refresh locks, rate limits, policy caches and resource leases as distinct contracts. A generic best-effort Backstage cache interface does not by itself promise atomic compare-and-set, durable storage, fencing or linearizability. Decide failure behavior for each operation and verify the actual backend semantics.

**Checks:** kill a worker immediately after an external commit, pause a lease holder past expiry, partition it from Redis, concurrently refresh a rotating provider grant, and run duplicate scheduled triggers. Verify which effects are safely retried, rejected, reconciled or reported unknown.

### 4. Redis roles, eviction and policy freshness

**What Open WebUI documents.** The [scaling guide](https://docs.openwebui.com/getting-started/advanced-topics/scaling/#step-2-add-redis) lists Redis uses including token revocation, OAuth refresh locks, task commands, live updates and shared presence/model data. Its room-channel mode has channel ACL and fleet-wide configuration requirements. A Redis-compatible protocol or a successful connection does not by itself establish equivalent cluster, failover or Pub/Sub behavior; the guide notes that alternative servers are not part of Open WebUI's tests.

**Our plan.** [Storage discovery](../discovery/05-context-memory-and-rag.md#L78) proposes a dedicated Redis connection for certain runtime stores, while another [note](../discovery/05-context-memory-and-rag.md#L288) proposes `volatile-lru` and TTLs even for leases and idempotency records. That deserves reconciliation: a TTL-bearing key eligible for eviction can disappear **before** its intended expiry. BD-02 must decide which data is durable and which caches can be lost; a dedicated instance alone does not guarantee persistence or no eviction.

**Recommendation.**

- For every Redis-backed feature specify whether loss, early eviction, restart, failover, stale reads, duplicate messages and partitions are tolerable. Separate expendable cache entries from correctness-critical state through an appropriate backend, capacity/no-eviction and persistence policy, or separate deployments where warranted. Fail explicitly when required guarantees cannot be met.
- Do not use an evictable cache entry as the sole proof of an unexpired lease, idempotency record, approval decision, revocation or durable checkpoint. TTL expiry is a cleanup mechanism, not a retention guarantee. Define what happens when capacity is exhausted; `noeviction` also produces write failures that must be handled.
- For security-critical policy or standing, version authoritative records and define cache freshness, invalidation and outage behavior. Pub/Sub invalidation may be missed during disconnect; reconcile versions or re-read before protected actions, and fail closed when current authorization cannot be established. Do not assume a live stream closure revokes an already-issued external credential.
- Isolate tenant namespaces and credentials, configure transport security and least-privilege ACLs, budget connections and memory, and monitor lag, rejected writes, eviction, reconnects and subscription failures. Decide which Redis deployment characteristics are required rather than mandating a particular product or server count in this review.

**Checks:** evict an idempotency or lock key early, lose a policy invalidation while one replica is disconnected, fail over the coordination service, and fill its memory. Verify that unsafe work does not proceed based on stale or missing state and that recovery is visible.

### 5. Shared files, indexes and coordinated recovery

**What Open WebUI does.** Its [shared-storage guide](https://docs.openwebui.com/getting-started/advanced-topics/scaling/#step-5-share-file-storage-across-instances) says PostgreSQL holds file metadata, while uploads require shared object storage or a shared filesystem; `/cache/` content may still need separate shared access. Changing the storage provider does not migrate files or rewrite paths. The pinned [S3 implementation](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/storage/provider.py#L146) first writes an upload locally and downloads objects to local paths for reads. Thus a cloud-backed installation still needs writable local space. The guide separately warns that embedded Chroma is unsuitable for concurrent multi-process writes.

**Our plan.** `ArtifactSink`, upload quarantine and [object tiering](../discovery/05-context-memory-and-rag.md#L258) already separate large content from metadata; `3.2.PL-11` proposes opaque claim-check references. Vector indexes are proposed as derived data, subject to the actual Mem0 and RAG storage contracts. The capability map's [persistence discussion](../requirements/RELEASE-SCOPE.md#L1665) distinguishes Temporal storage, SQL records and artifact content.

**Recommendation.**

- Inventory **all** data paths: originals, quarantined files, extracted text, sandbox scratch, previews, generated artifacts, provider downloads and indexes. For each identify durable versus disposable copies, encryption, quotas, identity/tenant scope and cleanup after crash, not only after graceful shutdown.
- Define the upload/commit protocol across object storage and metadata without pretending there is a cross-system transaction: staged object, checksum/size verification, metadata publication, retry and orphan reconciliation. Readers must not treat a partially uploaded or unscanned object as ready. For deletion, track authoritative tombstones, inaccessible objects, derivatives, indexes, backups and legal holds.
- Prefer short-lived workload identity where supported, bounded streaming rather than unbounded memory/disk buffering, and authorized indirection instead of exposing durable bucket paths as access control. A signed URL is a bearer capability until expiry; define its scope and revocation limitations if used.
- Test restore as a **coordinated set**: Temporal history, SQL product records, artifact bytes/versions, encryption keys, Mem0 data and vector indexes may have different backup points and retention. Identify how to detect missing or orphaned references and restore access controls; replaying or restoring an index cannot reconstruct content that was never backed up.
- Externalizing extraction or embedding can reduce per-replica resource duplication, but introduces new latency, quotas and data-egress boundaries. Select and authorize each destination; do not assume an external service is inherently private or available.

**Checks:** upload through one replica and read through another, kill a worker during upload, fill scratch storage, delete an artifact while an index remains, restore metadata without the corresponding object, and rebuild an index from the actual authoritative source.

### 6. Versioned rollouts, migrations and worker lifecycle

**What Open WebUI documents.** Its [upgrade guidance](https://docs.openwebui.com/troubleshooting/multi-replica/#updates-and-migrations) says one process should run migrations and that old and new instances must not serve the same database concurrently across a schema-changing release. It recommends stopping the fleet and migrating before restarting; replacing the application image alone does not reverse a database migration. That is Open WebUI's documented constraint, not a requirement we should automatically adopt.

**Our plan.** CD-15 requires a representative upgrade preserving workflow definitions and in-flight Temporal runs. `3.2.PL-08/13/14` propose replay-safe versioning, worker drain and replay testing. A [discovery note](../discovery/06-backstage-control-plane.md#L269) also proposes startup migrations, but a startup trigger alone does not prove multi-replica coordination or old/new schema compatibility.

**Recommendation.**

- Define compatibility independently for SQL schema/data, Temporal workflow history and worker routing, persisted session/event schemas, API/SSE contracts, broker channel formats, policy revisions, and encryption/signing key versions. An upcaster for stored JSON does not make workflow code replay-safe.
- Choose a migration ownership/locking strategy and test concurrent starts, failed/partial migrations and readiness. For zero-downtime upgrades, prove an expand/migrate/contract sequence and the supported old/new version window; otherwise plan a controlled maintenance window. Back up and test recovery, noting that application rollback is not automatically database rollback.
- Drain API connections and worker polls deliberately, with a bounded shutdown and clear in-flight Activity behavior. Handle hard kills as well as graceful termination; never rely on shutdown hooks to persist the only copy of critical state. Protect against incompatible workers picking up in-flight workflows and against poisoned work repeatedly killing replacement workers.
- Treat shared configuration, protocol-mode switches and keys as coordinated changes. Use compatible overlap/versioning where feasible, and validate readiness with non-secret configuration fingerprints and actual dependency connectivity. Design key rotation with old/new decrypt or verify overlap and an explicit retirement plan; do not distribute raw secrets through logs or workflow history.

**Checks:** deploy with a workflow paused for approval, race two migration starters, run old and new workers against compatible and incompatible data, interrupt a migration, rotate a key during an active session, and terminate a worker without a grace period. Verify recovery and rollback using a real representative upgrade test.

### 7. Capacity, health and degraded operation

**What Open WebUI documents.** Its [scaling guide](https://docs.openwebui.com/getting-started/advanced-topics/scaling/#step-1-switch-to-postgresql) points out that each worker can have multiple database pools, including a separate vector engine on the same server. It also notes repeated per-process extraction/embedding memory and per-message serialization/fan-out costs. Its suggested pool or thread counts are workload-specific examples, not safe defaults for our stack.

**Our plan.** `3.2.PL-16` proposes tenant admission quotas and task-queue capacity; `3.6.PL-09.1` and `3.7.PL-11` propose fleet/queue visibility. [Discovery](../discovery/02-durable-execution-engine.md#L293) considers separate interactive and background queues.

**Recommendation.**

- Budget connections **per destination** across API replicas, worker replicas, each configured pool, vector/Mem0 clients, migrations and administrative headroom. Account for autoscaling and rollout overlap; test the actual pool implementation instead of copying another product's numbers.
- Measure queue age and backlog, worker slots, provider rate limits, DB pool wait, stream fan-out, object-store latency, disk use, memory and tail latency. Scale workers against task-queue pressure and downstream capacity, not API CPU alone. Set per-tenant fairness, admission, backpressure and retry budgets so scaling cannot amplify an upstream outage.
- Distinguish liveness, readiness and functional health: a dependency failure may justify rejecting new work or marking a component degraded without restarting every replica in a loop. Define which read-only views remain safe when Temporal, SQL, Redis, object storage, authorization, Mem0 or telemetry is unavailable. Avoid falling back to stale authorization or broader credentials.
- Document connection draining, proxy timeouts and buffering for SSE, client reconnect/backoff and retry storms. Session affinity may hide process-local assumptions but is not a recovery strategy; test reconnect through a different replica.

**Checks:** double replicas while the database is near its connection limit, slow a model provider, exhaust a queue or scratch disk, restart the broker, and disconnect a client behind the ingress. Verify bounded resource use, clear health signals and tenant fairness.

### 8. OpenTelemetry across services without leaking data

**What Open WebUI does.** Its [OTel guide](https://docs.openwebui.com/reference/monitoring/otel/) describes independently enabled traces, metrics and logs exported over OTLP. It explicitly notes that SQLAlchemy instrumentation covers the sync engine, not its request-time async engine, so automatic instrumentation is not complete coverage. In the pinned [instrumentation hooks](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/utils/telemetry/instrumentors.py#L31), HTTP URLs and Redis command arguments can be added to spans; these fields can contain sensitive values depending on the operation. This is an observation about the hook, not a claim that every deployment leaks a secret.

**Our plan.** CD-09 confirms standard OTel and W3C propagation, `3.2.PL-15` proposes propagation across Temporal, and `3.7.PL-10/11` proposes run/trace correlation and worker health. SD-12 leaves Langfuse's launch role unresolved. The existing [header-scrubbing proposal](../discovery/07-nfrs-security-observability.md#L680) is necessary but does not by itself sanitize URLs, query strings, database statements, exception text or Redis arguments.

**Recommendation.** Trace Backstage request -> Temporal workflow/activity -> model, gateway and storage calls with explicitly tested propagation and meaningful service/deployment identity. Account for long waits, retries, child workflows and sampling; use links where appropriate rather than assuming one continuous span remains open for days. Keep `runId` correlation available in appropriately protected traces/logs, but avoid high-cardinality IDs or user content as unrestricted metric labels.

Apply redaction and allowlists **before export**, including automatic instrumentation, error paths and collector configuration. Test sensitive headers, query strings, path tokens, SQL/Redis arguments, prompts, tool outputs and exception messages with synthetic canaries. Govern collector authentication/TLS, destinations, tenant access, sampling, retention and exporter backpressure. A collector outage may lose diagnostic telemetry; define visibility and bounded buffering, while preserving separately required audit/usage records. Do not assume traces are complete, unsampled, immutable or suitable as the audit system of record.

**Checks:** follow a run across replicas and worker retries; disable sampling for a subset; make the collector unavailable; put synthetic secrets in URLs, database arguments and errors; and inspect cross-tenant trace links. Verify propagation, loss indicators, redaction and authorization at the actual destination.

### 9. Decisions and acceptance scenarios

| Decision or evaluation | Existing direction | What remains to decide |
| --- | --- | --- |
| Topology and state authority | CD-04, SD-02 / BD-04, BD-02 | Supported API/worker arrangements, store ownership, dependencies, degraded modes and reconciliation sources. |
| Events and reconnection | `3.6.PL-02`, BD-06 | Canonical events, retention, cursor and snapshot boundary, broker role, authorization and explicit expired-cursor behavior. |
| Coordination and side effects | `3.2.PL-10/14/16`, `3.4.PL-07`, BD-01 | Scheduler occurrence identity, idempotency, lease/fencing support and unknown external outcomes. |
| Redis and cache guarantees | BD-02, BD-05, BD-10 | Which uses require durable or atomic storage; eviction, partitions, policy freshness and backend-specific guarantees. |
| Shared storage and recovery | `3.2.PL-11`, `3.5.PL-01`, SD-14 | Artifact/metadata publication, local scratch, index ownership, cross-store backup consistency and restore testing. |
| Upgrades and operations | CD-15, `3.2.PL-08/13/14` | Migration coordination, mixed-version windows, worker routing, graceful and abrupt shutdown, key rotation and rollback. |
| Tracing and diagnostics | CD-09, `3.2.PL-15`, SD-12 | OTel instrumentation coverage, exporter security, sampling/retention, authorized trace UI and audit separation. |

**Cross-replica failure scenario:** an API replica streams a run while a worker executes a mutation. The live broker disconnects, the worker crashes after the provider commits, and the browser reconnects through another API replica. Verify authorized replay or explicit resync, Temporal lifecycle recovery, operation-ledger reconciliation and a truthful external outcome without duplicate mutation.

**Upgrade and recovery scenario:** a workflow waits for approval across a schema and worker upgrade; an artifact upload is interrupted and Redis loses transient state. Verify compatible workflow replay, migration ownership, current authorization, orphan cleanup and restoration from the correct authoritative stores. Explicitly identify any data that was never persisted and cannot be recovered.

---

## Pass 11: Roadmap - Usage Management and Accessibility

### Executive summary and review basis

As of **2026-11-30**, Open WebUI lists both [Usage Tracking and Cost Management](https://docs.openwebui.com/roadmap/#usage-tracking-and-cost-management) and [Accessibility](https://docs.openwebui.com/roadmap/#accessibility) as **in progress**. This describes its direction, not a delivery date or proof of a completed feature. Its existing analytics and our metering comparison are covered in Pass 9; this pass adds roadmap and discussion findings rather than repeating that analysis.

For our platform:

1. **Usage and cost management already have substantial proposals**, especially per-run enforcement and a usage read API. Per-user/team budget scope, enforcement semantics and a user-facing usage experience need explicit requirements and launch-scope decisions.
2. **Accessibility should be a cross-cutting requirement for core experiences**, not merely an optional visualizer widget or a future high-contrast switch. Our incoming Workflow Builder analysis mentions accessible graph navigation, but the reviewed capability map does not establish a comprehensive accessibility target or acceptance process.

The discussion posts below are community reports and proposals, not necessarily maintainer commitments or current behavior. Source observations refer to the Open WebUI revision pinned in Pass 1. This was not an accessibility audit, assistive-technology test, billing validation or implementation; no launch decision or compliance claim is made here.

### 1. Usage tracking and cost management

**What the roadmap and community say.** The roadmap calls for per-user and per-model breakdowns and team budget controls. Open WebUI's existing [analytics guide](https://docs.openwebui.com/features/administration/analytics/) already describes saved-message token aggregation and personal/admin views, but distinguishes missing and partial usage; it does not establish a complete invoice or budget-enforcement system. Pass 9 explains the coverage limits.

- In [discussion #14337](https://github.com/open-webui/open-webui/discussions/14337), a user reported that a global filter did not see every cost-producing action, including some embeddings and image generation. A responder described filters as incomplete for this purpose and suggested external tracking. This 2025 discussion is not a current coverage audit, but illustrates why a chat filter alone is an unreliable accounting boundary.
- [Issue #23323](https://github.com/open-webui/open-webui/issues/23323) requested per-user/group token and message caps, warning versus blocking, and visible remaining quota. It was **closed** when checked; closure alone does not establish that the requested feature shipped or why it closed. Its proposal to check recorded usage before a call does not by itself resolve concurrent spending or unreported costs.
- In [discussion #31908](https://github.com/open-webui/open-webui/discussions/31908), a contributor described a third-party gateway that reserves estimated maximum cost across chat and user budgets before dispatch. The author reported testing against a stub, not a real provider, and identified limits including chat-completion-only coverage, a single SQLite-backed gateway, forwarded personal information and conservative output reservations. This is a useful design example, **not an endorsement or verification** of that product.
- [Discussion #34637](https://github.com/open-webui/open-webui/discussions/34637) proposes an optional, keyboard-focusable conversation-branch usage popover, including partial costs. Its author explicitly distinguishes a visible branch total from account-wide background charges. It is a request with a local prototype, not proof of an upstream feature.

**Our plan.** `3.3.PL-03/04`, `3.2.PL-14`, `3.6.PL-10` and `3.7.PL-08/09` propose per-node usage, rate-card estimates, a durable **per-run** budget and an authorized usage/cost API. [Discovery](../discovery/07-nfrs-security-observability.md#L428) also sketches run, user, team and provider limits, but its thresholds, Redis implementation and automatic model downgrade are proposals, not settled launch behavior. `3.6.UR-04` / SD-16 leaves advanced billing and quota widgets open.

**Recommendation.**

- Evaluate personal usage and authorized team/operator views alongside the existing API. Clearly label the scope: one response, selected branch, run including children, user, team or tenant. A selected branch's visible cost is not necessarily total spend across retries, alternative branches, background tasks or provider charges. Include known/partial/unknown coverage and distinguish estimates from invoices, as in Pass 9.
- Decide which **run, user, team, tenant and provider** limits actually ship, who sets them, time windows and time zones, attribution when ownership changes, precedence when several limits apply, and whether each warns, blocks or requires approval. Do not equate group membership with a budget owner or promise a team cap solely because run caps exist.
- If shared caps are required, specify an atomic reservation/settlement contract across concurrent runs and replicas, with stable attempt identities, expiration/recovery of abandoned reservations and reconciliation of uncertain provider outcomes. A dashboard query followed by a separate “check then spend” can race. Conservative reservations can reject affordable calls, while missing usage, provider-side charges and late reports prevent an unconditional no-overshoot or exact-bill guarantee.
- Meter model calls, retries, child/background work and other billable services such as embeddings or media generation **where integrated**; expose unsupported or unknown coverage. Attribute costs at trusted server boundaries rather than relying solely on client-supplied user/team headers. Any downstream gateway receiving identity data needs an explicit trust, privacy and egress contract.
- Provide understandable warnings and exhaustion states with budget scope, reset or remediation information as policy permits. Keep access-controlled individual usage separate from team aggregates, and evaluate small-group disclosure and export privileges. An automatically cheaper model is not a safe fallback unless explicitly approved for that task and data.

**Checks:** two runs reserve against the same team budget simultaneously; a retry's provider outcome is unknown; a visible conversation branch excludes a discarded but billable attempt; usage arrives after a reporting window; and a user changes teams. Verify enforcement, attribution, actual-versus-estimated labels and what each viewer may see.

### 2. Accessibility

**What the roadmap and community say.** Open WebUI's roadmap names screen readers, keyboard navigation, ARIA and high-contrast modes as ongoing work. In [discussion #20505](https://github.com/open-webui/open-webui/discussions/20505), a user described unlabeled icon buttons, hover-only controls, focus/order issues and difficulty discovering streaming responses; a maintainer characterized accessibility as ongoing incremental work. In [discussion #23212](https://github.com/open-webui/open-webui/discussions/23212), a contributor proposed a WCAG 2.2 AA-oriented approach covering landmarks, labels, live updates, keyboard access and reduced motion. [Discussion #26774](https://github.com/open-webui/open-webui/discussions/26774) illustrates the harder shared-component cases: focus in portaled menus, settings tabs and dialogs.

Those reports are historical, not evidence that every cited problem still exists. For example, the pinned source has a [polite chat log](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/src/lib/components/chat/Messages.svelte#L542) and [generation/completion status](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/src/lib/components/chat/Chat.svelte#L667). Its [changelog](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/CHANGELOG.md#L79) describes additional keyboard and screen-reader improvements. Of two representative proposals in discussion #26774, [open-webui/open-webui#26769](https://github.com/open-webui/open-webui/pull/26769) was merged and [open-webui/open-webui#26767](https://github.com/open-webui/open-webui/pull/26767) was closed without merging when checked; neither status proves full conformance or that an equivalent change is absent.

**Our plan.** `3.6.PL-03` proposes approval surfaces, `3.6.PL-05` a core run inspector and DAG, and `3.6.PL-02` live streaming. Our [Workflow Builder analysis](ANALYSIS_WORKFLOW_BUILDER_ANALYSIS.md#L95) already recommends an accessible text/list alternative to a graph and testing keyboard, focus and screen-reader behavior. The reviewed release map discusses localizing accessibility text, but does not state a comprehensive WCAG target or a verified conformance assessment. This is a requirements gap to evaluate, not a finding that every current UI is inaccessible.

**Recommendation.**

- Treat accessibility as a cross-cutting quality requirement for **all core user and operator journeys**, including chat, run inspection, approvals, memory management, artifact review, settings and administration. Evaluate **WCAG 2.2 AA** as a target using the [W3C reference](https://www.w3.org/WAI/WCAG22/quickref/); decide the applicable target, supported assistive technology and organizational/legal obligations separately. ARIA attributes or a component library alone do not establish conformance.
- Use semantic headings, landmarks, labels and native controls; ensure icon-only buttons have meaningful accessible names and hover actions are also available on focus/touch. Follow appropriate [WAI-ARIA patterns](https://www.w3.org/WAI/ARIA/apg/) for dialogs, menus and tabs, including sensible focus placement, visible focus, Escape behavior and focus restoration. Do not apply a modal focus trap to every popup.
- Make live state understandable without flooding speech with every token: announce meaningful state transitions such as generating, approval required, failed, stopped and completed; let users navigate and read the actual response. Do not steal focus on incoming events. Test announcement timing, duplicates, reconnects and multiple concurrent runs with real screen readers; a live-region attribute alone is not proof of usable behavior.
- Give the DAG and charts an equivalent navigable textual representation with node/attempt relationships, status, errors, values and accessible actions. Do not rely on color, motion or graph position alone. Support keyboard use, responsive reflow and zoom, contrast in all supported themes, reduced motion and system-level contrast settings. Account for dynamically rendered and virtualized content.
- Make approvals and clarification forms accessible end to end: labels, validation errors, action descriptions, deadlines and focus restoration. If a timeout is security-sensitive, do not silently extend it or weaken policy; define an accessible request/renewal path consistent with approval rules. Provide accessible alternatives for any voice-only or visual-only interaction.
- Include automated accessibility checks in component/integration tests where the existing toolchain permits, but pair them with keyboard-only and representative screen-reader/manual testing, including users with disabilities where feasible. Track known gaps and evidence against the chosen standard; do not make a blanket conformance or legal-compliance claim from automated scans.

**Checks:** complete a run and a consequential approval using only a keyboard; follow streamed output with a screen reader while another run updates; open and close a portaled menu and dialog; inspect a failed node without seeing the DAG or its colors; and use settings at high zoom with reduced motion. Verify names, focus, announcements, state and equivalent actions.

### 3. Decisions to carry into requirements

| Topic | Existing direction | Decisions or requirements to resolve |
| --- | --- | --- |
| Usage and budgets | `3.6.PL-10`, `3.7.PL-08/09`; SD-16 for advanced widgets | Launch scopes and views, trustworthy attribution, partial/unknown usage, concurrent enforcement, cost reconciliation and administrative permissions. |
| Accessibility | Core `3.6.PL-02/03/05`; cross-cutting quality | Target standard and supported assistive technologies, ownership, accessible equivalents, acceptance tests and evidence; include core journeys regardless of optional widget scope. |

---

## Pass 12: Planned Roadmap - Full Internationalization Coverage

### Executive summary and review basis

As of **2026-11-30 UTC**, Open WebUI lists [full internationalization coverage](https://docs.openwebui.com/roadmap/#full-internationalization-i18n-coverage) as **planned**. It wants localization to reach everyday chat, workspaces, settings, administration, notifications and errors consistently. That is a plan to close gaps, not a claim that internationalization does not already exist or a commitment to a specific release date.

Our [release-scope discussion](../requirements/RELEASE-SCOPE.md#L2576) already recommends localization readiness, locale-aware formatting, stable API errors and separate treatment of model output. It does **not** settle launch languages, full coverage, locale precedence or a translation-maintenance process. I recommend carrying these into cross-cutting requirements and applying them to every core journey, while deciding separately which languages and resource types ship initially.

This is a documentation and source review, not a language-quality audit, runtime test or product decision. Live Open WebUI documentation and historical community reports may describe different revisions from the source pinned in Pass 1.

### 1. What Open WebUI already has

- **Interface language:** the pinned [language registry](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/src/lib/i18n/locales/languages.json#L1) lists many language/region choices. Its [i18n initialization](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/src/lib/i18n/index.ts#L99) uses i18next, dynamically loaded dictionaries, detection, stored preference, an installation default and English fallback. The [personal settings selector](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/src/lib/components/chat/Settings/General.svelte#L219) allows a user to switch language. Listing a language does not prove complete or reviewed translation.
- **Translation lifecycle:** its [parser configuration](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/i18next-parser.config.ts#L1) extracts frontend keys; the [catalog checker](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/scripts/i18n/check.mjs#L20) validates types and interpolation, with some repair behavior. [Frontend CI](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/.github/workflows/frontend.yaml#L41) runs extraction/checking and requires a clean diff. Empty values are permitted, so passing those checks does not prove complete or accurate translations.
- **User-created resource labels:** the live [translations guide](https://docs.openwebui.com/features/administration/translations/) describes optional per-language display fields for models, tools, skills, banners and other resources. For these fields it documents exact-locale, base-language, then original-text fallback; the pinned [resolver](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/src/lib/utils/localizedContent.ts#L14) illustrates that order. Display translations do not change resource IDs, submitted values or the original model/tool instructions. The guide says translations are authored or imported, not automatically generated.
- **Admin wording overrides:** the live guide also describes overrides for shipped interface text, with placeholder validation and an **exact-language** override scope; other users pick up a saved change on reload. This is separate from translating resource metadata and does not have the same fallback rule. The pinned [settings translation assembly](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/src/lib/i18n/settings-translations.ts#L4) also has special fallback behavior for semantic `settings.*` keys. Do not assume one fallback algorithm applies to all content.

### 2. Lessons from reported gaps

- [Discussion #31448](https://github.com/open-webui/open-webui/discussions/31448) describes new Turkish strings becoming untranslated as UI features changed; a later comment reports many were filled and some technical parameter names intentionally retained. This is a historical example of **translation drift**, not a current completion count.
- [Issue #35219](https://github.com/open-webui/open-webui/issues/35219), open when checked, reports inconsistent note-date localization in v0.13.5 and references the pinned revision. The pinned [note editor](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/src/lib/components/notes/NoteEditor.svelte#L1428) does pass UI language and translated format strings directly to its date formatter. This illustrates that translated words and a language selector do not automatically make date formatting or relative dates correct; the issue is a report, not our own runtime verification.
- [Issue #35073](https://github.com/open-webui/open-webui/issues/35073) reported that admin override validation compared placeholders against a semantic key rather than its default message. The cited revision's [dictionary validator](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/src/lib/utils/translationDictionary.ts#L10) illustrates this failure mode for callers without a source dictionary. [open-webui/open-webui#35127](https://github.com/open-webui/open-webui/pull/35127) was subsequently merged; don't assume the report still applies to newer versions.
- [Issue #32778](https://github.com/open-webui/open-webui/issues/32778) reported an RTL clarification card layout problem and is now closed. Whether or not that particular report is fixed, it highlights a distinct requirement: generated/user-entered content can have a different direction from the surrounding UI. [W3C direction guidance](https://www.w3.org/International/questions/qa-html-dir) covers structural direction, logical layout and runtime text.

### 3. Comparison with our platform

**Already proposed.** The release-scope discussion recommends translation keys for UI and accessibility text, localized numbers and dates, explicit time zones, structured API error codes, and separate evaluation of agent response language. It also recommends currency-aware money types rather than inferring a budget currency from UI language. Scheduling has its own proposed timezone and overlap rules under `3.2.PL-18`; localization must not change when a job runs.

**Host integration.** [Backstage's i18n documentation](https://backstage.io/docs/plugins/internationalization/) describes plugin translation references and resources backed by i18next. Backstage provides mechanisms, not automatic translation of our UI or every third-party plugin. The reviewed app/plugin source search did not find uses of the Backstage translation APIs; this is a search observation, not proof of repository-wide coverage. The host application's actual frontend system, Backstage version and available resources determine the integration; do not assume every deployment uses the same app shell or adopts Open WebUI's Svelte implementation.

**Not yet decided.** Which languages and regional variants are supported at launch; the fallback and preference contract; whether user or operator-authored metadata needs translations; how backend-generated notifications select language; and the ownership, testing and ongoing coverage standard for translation remain to be decided. These are proposed requirements, not an instruction to ship every Open WebUI language or build an admin translation editor.

### 4. Recommended requirements and design boundaries

1. **Cover complete journeys.** Externalize product-owned labels, menus, tooltips, validation, empty/loading/error states, notification text, accessible names and live announcements across chat, run inspection, approvals, artifacts, workspaces and administration. Include host integration and supported plugin surfaces in the coverage inventory. Preserve technical identifiers, configuration values, code, paths, URLs and machine-readable enums.
2. **Use host translation infrastructure.** Prefer Backstage's typed translation references/resources and stable, contextual message keys for our frontend plugins. Use whole messages and locale-appropriate plural forms rather than concatenating fragments; allow translators to reorder placeholders. Supply translator context and validate placeholders against the **default message**, including plural and rich-text cases. Provide default-language text for fallback and avoid displaying raw semantic keys when a catalog is incomplete.
3. **Define preference and fallback explicitly.** Decide whether language and formatting locale are one or separate preferences; specify user choice, installation default and browser negotiation precedence, supported BCP 47 tags, script/region-aware fallback and what happens for an unsupported or missing translation. Avoid choosing an arbitrary sibling region or script. Clarify persistence across devices and what happens when resources fail to load. Resolve mixed-language fallback visibly enough for support and set appropriate language metadata for assistive technology where feasible.
4. **Separate UI localization from content.** Preserve original user text, model output, source documents, tool results and code; do not silently translate or overwrite them. An agent response-language preference is a separate, optional, authorized runtime input, not a guarantee of output language or translation quality. Evaluate multilingual prompts, tool use, safety and retrieval by language; never use translated labels to choose a tool, identify a resource, make a policy decision or alter approved workflow semantics.
5. **Treat authored metadata as a separate capability.** If translations for workflow names, descriptions, prompts, tool labels or announcements are needed, specify permitted fields, author/editor permissions, versioning, import/export, search over original and localized names, and per-field fallback. Preserve immutable IDs and executable specifications. Any localized wording that changes an approval's meaning or a model instruction needs its own review and versioning; display-only translation is not permission to change execution.
6. **Keep locale, time zone and currency independent.** Format numbers and dates with locale-aware libraries and explicit time-zone handling; retain canonical timestamps, durations, decimal-safe amounts and currency codes in storage/APIs. Clearly label local time and zone for approvals and schedules, including daylight-saving transitions; a viewer's display locale must not move an existing deadline. Format a cost in its recorded currency, not an inferred currency or an unapproved conversion.
7. **Localize errors and asynchronous communication safely.** Carry stable, versioned error/status codes and safe structured parameters across APIs and events; translate user-facing messages at an appropriate boundary without exposing provider diagnostics or secrets. Decide whether notifications use the recipient's current preference at delivery, a captured preference or another documented policy. Preserve original audit facts, timestamps and identifiers independently of later catalog changes; unknown codes need a safe, understandable fallback and diagnostic correlation.
8. **Support scripts and accessibility.** For supported RTL languages, use appropriate document and content language/direction, logical layout, and isolation for mixed-direction user content, identifiers and numbers. Test translated text expansion, zoom/reflow, keyboard and screen-reader labels in both directions. Coordinate this with the accessibility recommendations in Pass 11; neither RTL rendering nor a translation catalogue alone establishes accessibility.
9. **Maintain quality.** Inventory supported languages and critical surfaces, owners and release gates; track missing, empty, stale and intentionally untranslated entries separately. Define coverage denominators and target thresholds through product decisions, not a raw key count. Check extraction, key availability, message/placeholder and plural validity in CI; use pseudo-localization, representative end-to-end flows and human linguistic review. Machine translation, if used, needs an approved review and data-handling process, especially for sensitive material.

**Acceptance scenarios to refine:** switch UI language during a running stream and reopen it on another device; load a missing regional translation and a failed catalog; review an approval with an RTL question and LTR resource ID; view the same scheduled deadline across a daylight-saving transition and two time zones; receive a localized async error after a preference change; and display a EUR cost in an English UI without converting it. Verify language, direction, fallback, accessible labels, unchanged execution/IDs, safe diagnostics and the intended notification/audit policy.

### 5. Decisions to carry into requirements

| Topic | Existing direction | Decisions or requirements to resolve |
| --- | --- | --- |
| Localization readiness | Release-scope i18n discussion; Backstage plugin resources | Supported launch languages, scope and coverage thresholds; ownership, host compatibility, fallback and translator workflow. |
| User, locale and authored content | `3.2.PL-18` for scheduling; Pass 11 for accessibility | Preference persistence and precedence; time zone, currency and RTL behavior; whether resource metadata is translatable and how revisions are reviewed. |
| Agent and asynchronous output | Stable error codes and separate model-language concern proposed in release scope | Response-language policy and evaluation; safe error/notification localization; durable event and audit semantics. |

---

## Pass 13: Planned Roadmap - Continuous Quality Monitoring

### Executive summary and review basis

As of **2026-11-30 UTC**, Open WebUI lists [continuous quality monitoring](https://docs.openwebui.com/roadmap/#continuous-quality-monitoring) as **planned**. The roadmap describes configurable automated criteria, review of historical conversations and a sample of new activity, explanations, and links back to conversations. It does not specify the final evaluator design, privacy model, release date or effectiveness.

This is relevant to our platform: it would help identify recurring issues in real conversations and workflow runs that offline test cases miss. We already propose offline evaluations; **production evaluation and its launch scope remain open under SD-20**. I recommend designing an optional, governed online-monitoring path, but not treating an automatic score as proof of correctness, a safety gate or a decision to include it at launch.

This pass reviews documentation and selected sources, not a deployed implementation or a benchmark. It does not choose Langfuse, change SD-12/SD-14/SD-20/SD-21, or commit upcoming roadmap items such as expert review or regression-test management.

### 1. What Open WebUI describes today

The existing [evaluation guide](https://docs.openwebui.com/features/administration/evaluation/) describes user thumbs-up/down feedback, snapshots of rated chats, and a leaderboard based on comparisons with sibling responses. Pass 9 explains its limits. User feedback and comparative Elo are **different** from automatically checking a sample against defined policy, grounding or task-completion criteria; the roadmap does not establish that the latter is already delivered.

Related community discussions show why the feature matters, but are not specifications or proof of current functionality:

- In [discussion #22620](https://github.com/open-webui/open-webui/discussions/22620), a user requested configurable feedback reasons such as missing context or retrieval errors, potentially varying by model. Feedback categories can help investigation, but a user rating is not an independent correctness verdict.
- In [discussion #13304](https://github.com/open-webui/open-webui/discussions/13304), participants discussed the difficulty of getting retrieved chunks and sources for RAG evaluation. A later commenter said streaming responses already included sources; the historical thread does not establish what every current endpoint exposes or whether those sources are the exact context supplied to the model.
- In [discussion #19302](https://github.com/open-webui/open-webui/discussions/19302), a user reported trouble evaluating a knowledge-backed assistant through a Langfuse integration. The unanswered 2025 report is a concrete integration question, not proof of a current compatibility limitation.

### 2. Our existing direction

| Area | Current plan | How it relates |
| --- | --- | --- |
| Offline evaluation | `3.7.PL-16` proposes trajectory replay and golden datasets before release. | Evaluates curated cases or recorded interactions; it does not measure representative current production traffic by itself. |
| Online evaluation | `3.7.UR-03` and **SD-20** leave production scoring and developer-trust KPIs unresolved. [Discovery](../discovery/07-nfrs-security-observability.md#L84) proposes asynchronous sampling, alerts and human review. | Covers much of the roadmap idea, but sampling rates and claimed zero latency in discovery are examples/aspirations, not accepted guarantees. Historical backfills and evidence access also need explicit design. |
| Traces and run inspection | CD-09 confirms OpenTelemetry tracing; `3.2.PL-15` proposes trace propagation, and `3.6.PL-05/16` a run inspector and authorized trace links. | Useful correlation, but traces do not automatically contain authorized, complete evaluation evidence. **SD-12** leaves Langfuse's role open. |
| Security and retention | `3.7.PL-04/06/17` propose redaction, resource-scoped access and retention; **SD-14** covers regulated-data scope. | Evaluation data, explanations and any copies or external exports need their own policy, access and lifecycle controls. |
| Runtime decisions and releases | Runtime verifiers and approval controls serve individual runs; **SD-21** covers release governance. | Monitoring observes and informs investigation; it is not automatically a runtime authorization decision or release gate. |

The [comparative evaluation proposal](../discovery/07-nfrs-security-observability.md#L205) also emphasizes independently accepted outcomes, false success, human effort and cost. That is important for agent workflows: a plausible final answer alone does not establish that a requested change was made, verified, approved or deployed.

### 3. What to evaluate - and what a result means

Use **separate, versioned criteria** rather than one general “quality” score:

| Criterion | Potential evidence | Important limitation |
| --- | --- | --- |
| Policy-related response quality | Versioned, applicable policy text; request and response; explicit rubric. | A model's opinion that text follows policy is not proof of compliance and must not replace deterministic authorization, redaction or approval controls. |
| Grounding in supplied material | The answer and the **actual authorized context supplied**: retrieved chunks or document revisions, citation references and truncation/filtering information where available. | Citation presence is not entailment, and a supported answer is not necessarily true or complete. Missing or inaccessible source content makes some checks inconclusive. |
| Request resolution | Original request, final response and, when authorized and relevant, workflow outcomes and independent verification evidence. | A confident answer or “completed” state does not prove the real-world task was resolved; user acceptance and downstream results can arrive later. |
| Structured and operational behavior | Output schemas, recorded tool calls, explicit approvals, errors and independent checks. | A valid schema or expected tool sequence alone does not establish a correct or safe outcome. |

Prefer deterministic checks for properties they can actually establish, and use model-based judging as a calibrated supplement for subjective or semantic criteria. Allow a result to be **pass, fail, inconclusive or error** as appropriate to the criterion; distinguish not sampled, ineligible, skipped, pending, expired evidence and evaluation failure from a clean pass. Explanations are evaluator-produced claims, not verified evidence: link to authorized supporting evidence and show uncertainty or missing inputs.

### 4. Recommended design if online monitoring is adopted

1. **Define the unit and coverage.** Select whether each criterion applies to a response, turn, run, child run or specific tool/retrieval operation. Define eligibility, excluded data and terminal/partial states, and avoid treating a partial stream or retry as a completed independent answer. Preserve logical run, attempt and revision identity; deduplicate evaluation jobs without hiding legitimately distinct attempts.
2. **Support both new and historical inputs.** Define configurable sampling for eligible new activity and separately authorized, bounded historical backfills with explicit time range, selection, cost estimate, progress and cancellation. Pin the evaluator/rubric and resolved policy version for each batch; identify whether a historical assessment uses policy and evidence **as of the run** or an explicitly selected later revision. Do not silently use today's documents or re-run live tools to reconstruct what the model saw.
3. **Record provenance and honest outcomes.** For each evaluation retain the subject reference, criterion and evaluator versions, model/provider where used, selected evidence references or approved snapshot, timestamps, status, result and bounded explanation. Record missing, redacted, deleted or unauthorized context and why scoring was inconclusive; avoid fabricating a groundedness result. Model aliases and remote providers may change, so version records support investigation rather than guaranteeing exact reproducibility.
4. **Separate collection from inference.** Obtain the least sensitive evidence needed through authorized platform boundaries; do not assume OTel spans contain all prompts, documents or artifacts. If essential evidence was not retained or access has expired, report an incomplete evaluation rather than turning on unrestricted trace capture. Avoid placing full prompts and documents into telemetry just to make a vendor's evaluator work.
5. **Protect evaluation data.** Scope rules and results by tenant and resource; independently authorize viewing aggregates, explanations, source documents, conversations and trace links at access time. A score or quoted rationale may itself reveal restricted material. Govern evaluator model/processor destinations and egress, apply classification and minimization before export, retain and delete derived data under defined policies, and respect applicable holds. Do not rely on redaction alone or treat a rating as permission to use data for training.
6. **Treat evaluated content as untrusted.** Responses, retrieved documents and tool output can contain instructions aimed at the judge. Isolate them as data, constrain evaluator capabilities and output schemas, test adversarial examples, and never let a judge follow content instructions or exercise production write tools merely to score a run. An evaluator has no authority to alter production data, approve an action or override a policy denial.
7. **Calibrate and report coverage.** Compare judges with representative human-labeled examples, including false positives, false negatives, disagreements, multilingual cases and edge cases. Show eligible, sampled, completed, inconclusive and failed counts, sampling method, time window, versions and data lag next to scores. Report uncertainty and cohort changes; biased samples and missing evidence must not appear as improved quality. Define thresholds and alert routing only after calibration and product review.
8. **Bound operational impact.** Run monitoring outside the user response path where appropriate, with explicit queue/backfill limits, cost budgets, retries, idempotency, rate limits and overload behavior. Attribute judge and storage costs separately from the original run; expose backlog, dropped/skipped work and failures. Asynchronous work can still contend for provider capacity and infrastructure, so do not promise zero latency or free monitoring.
9. **Close the loop deliberately.** Enable authorized investigation and review of individual findings, with corrections and evaluator disagreements retained as appropriate. Promotion of a production case to an offline dataset requires separate approval, minimization, provenance and retention; no automatic training, prompt modification, model promotion or user-performance ranking follows from a low score.

### 5. Possible observability integration

If SD-12 later permits Langfuse, its [online evaluation guide](https://langfuse.com/docs/evaluation/get-started/online) describes rules with filters, sampling, evaluators and historical batch evaluation; it also describes deterministic code checks and model-based judges. Its current [judge documentation](https://langfuse.com/docs/evaluation/evaluation-methods/llm-as-a-judge) says observation-level evaluators access the selected observation's data, **not automatically its sibling or child observations**. A final-response score that needs retrieval evidence therefore needs an explicitly designed, authorized evidence mapping; a trace ID alone is insufficient.

That documentation also describes deprecation of older trace-level evaluators in Langfuse v4, with differing cloud and self-hosted cutover conditions. Verify the deployed version and integration before relying on any vendor behavior. This is one possible adapter, not a requirement to send production content to Langfuse or to depend on it for platform-owned authorization and data governance.

**Acceptance scenarios to refine:** a historical run lacks its original retrieved chunks; a policy changes between the run and backfill; a judge sees malicious instructions in a document; a sampled response has an expired source link; a reviewer loses conversation access after a result is created; and a monitoring queue falls behind or the judge provider fails. Verify explicit inconclusive/error states, correct versions, authorization, no production side effects, bounded resource use and accurate coverage counts.

### 6. Decisions to carry into requirements

| Topic | Existing direction | Decisions or requirements to resolve |
| --- | --- | --- |
| Launch and measurement | `3.7.PL-16`, `3.7.UR-03`, SD-20 | Whether online monitoring ships, target criteria and units, historical backfills, sampling, thresholds and ownership. |
| Evidence and privacy | `3.7.PL-04/06/17`, SD-14 | Permitted evidence and destinations, missing-context behavior, access to results and links, derived-data retention and deletion. |
| Integration and action | CD-09, `3.6.PL-05/16`, SD-12, SD-21 | Vendor/host integration, evaluator versioning and cost; review workflow; which, if any, alerts or promotion decisions require separate approval. |

---

## Pass 14: Planned Roadmap - Configurable Analytics

### Executive summary and review basis

As of **2026-11-30 UTC**, Open WebUI lists [configurable analytics](https://docs.openwebui.com/roadmap/#configurable-analytics) as **planned**. It describes selecting measures and grouping levels, defining organization-specific request categories and quality measures, and saving views that combine usage, latency and cost by dimensions such as department, model and business process. It does not specify the final query language, supported metrics, permissions or release date.

Our planned usage API, run projections and operational metrics are building blocks, but they are **not yet a commitment to a general-purpose analytics builder or saved dashboards**. This feature could help operators and teams answer focused questions without inventing a new dashboard for each one. The key design work is defining what a metric counts, how records at different levels relate and what each viewer is allowed to see.

This source review is not an implementation, privacy audit or benchmark. It builds on usage/cost analysis in Passes 9 and 11 and quality-monitoring analysis in Pass 13 rather than restating them. It does not decide SD-12, SD-14 or SD-20, select an analytics product, or commit a launch scope.

### 1. Open WebUI's current baseline and community feedback

The live [analytics guide](https://docs.openwebui.com/features/administration/analytics/) describes an admin dashboard with time and group filters, assistant-response/token counts, model and user tables, and an optional session drill-down. It also documents a separate personal usage view. The admin charts use server time; personal activity is bucketed in the user's time zone. The dashboard is based on saved message history, and the guide distinguishes missing or partial token records in session details. As discussed in Pass 9, this is useful reporting but is not a complete billable-attempt ledger.

At the pinned revision, the [summary query](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/models/chat_messages.py#L637) filters assistant messages and resolves group members when querying; the [analytics router](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/routers/analytics.py#L24) separates admin access from the additional chat-access setting. Group filtering by current membership is not necessarily historical cost-center attribution.

Community requests illustrate design choices rather than establish roadmap commitments or current defects:

- In [discussion #24862](https://github.com/open-webui/open-webui/discussions/24862), a user proposed giving finance or team leads analytics access without full administrator privileges. A maintainer noted that message-derived analytics are not a complete financial source of truth and that deleting chats affects the visible data.
- In [discussion #34725](https://github.com/open-webui/open-webui/discussions/34725), a user proposed hiding names and email addresses while retaining stable per-user IDs and activity counts. A maintainer cautioned that this does not make the underlying data anonymous or by itself establish privacy-law compliance. The discussion is a proposal, not proof the feature shipped.
- [Issue #31628](https://github.com/open-webui/open-webui/issues/31628), open when checked, requests CSV/Excel export respecting the chosen date range and filters. Export also needs authorization and data-handling rules; a report that is safe to view is not automatically safe to distribute.
- [Issue #33206](https://github.com/open-webui/open-webui/issues/33206), now closed, reported a historical inconsistency in which a model drill-down ignored the selected group filter. This is a useful test case, not a claim that the current version still has the defect. A display filter is also **not** an authorization boundary.

### 2. Our existing direction

| Building block | Proposed or confirmed direction | What it does not settle |
| --- | --- | --- |
| Usage and cost | `3.3.PL-03/04`, `3.6.PL-10`, `3.7.PL-08` propose per-node usage, rate-card estimates and an authorized read API. [Discovery](../discovery/06-backstage-control-plane.md#L5) lists workflow, node, model, ownership and time dimensions. | A configurable report builder, full cost coverage, financial reconciliation or a definition of every business dimension. |
| Operations and traces | CD-09 confirms OpenTelemetry tracing; `3.6.PL-09.1` and `3.7.PL-10/11` propose fleet health, run-to-trace correlation and worker/queue metrics. | Whether a unified analytics interface or a particular external dashboard serves all these audiences. |
| Quality | `3.7.PL-16` proposes offline evaluations; `3.7.UR-03` and **SD-20** leave online evaluation and trust KPIs open. | Organization-defined live quality measures, labels or dependable population-wide scores. See Pass 13. |
| Authorization and data | `3.7.PL-04/06/17` propose redaction, resource-scoped access and retention; **SD-14** remains open. | Which aggregates, dimensions, drill-downs, saved views and exports each role may access. |

The roadmap's **request categories** are not the same as our existing tool/capability categories: one describes the business intent of a request; the other describes an available capability. A Backstage Catalog owner, team membership and a finance department or business process are also distinct concepts, even if an installation maps some of them together.

### 3. Define measures before composing views

If configurable analytics is adopted, start with a small, documented measure and dimension catalog rather than arbitrary aggregation over every stored field. Example questions and contracts:

| Question | Unit and measures to define | Interpretation |
| --- | --- | --- |
| Which workflows use the most model resources? | Billable **model-call attempts**, input/output or other supported usage units, estimated cost, workflow revision and model/provider. | A run can contain multiple calls and retries; a call can be billed even when it fails. Unknown usage or prices stay unknown, and estimates are not invoices. |
| Where is time spent? | Per **run**, response and tool/call attempt: start/end boundaries, wall-clock duration, outcome and relevant queue or approval wait. | End-to-end time is not the sum of parallel step durations; queue time, human waiting and active execution answer different questions. |
| Which requests need attention? | Authorized **request or run**, governed category, specific quality criterion/result, evaluation version and eligible/sample/completed counts. | Feedback and sampled judge scores are not automatically representative or proof of task success. An unscored request is not a pass. |
| What does a team or process consume? | Each record's defined **ownership/cost-allocation** basis and effective time, approved process classification, usage and window. | A user can move teams or work on multiple services; current membership, run owner and historical cost center yield different answers. Overlapping groups must not silently double the grand total. |

Keep the unit, population, numerator/denominator, units of measurement, success/error definition, time basis, version and source visible with each result. A metric such as “average cost per resolved request” needs a defined resolution signal and alignment between the cost and outcome populations. If only some requests have evaluated outcomes or known costs, display the coverage and avoid implying the ratio covers everyone.

### 4. Recommended design if configurable analytics is adopted

1. **Preserve grain and lineage.** Define stable identities and relationships among conversations, turns, responses, logical runs, child runs, nodes, tool/call attempts and evaluation results. Aggregate each fact at its own grain before joining: a run with multiple tool calls and scores must not multiply its model cost. Define child-run inclusion, retries, streamed usage updates, late-arriving records and deduplication; make counts of distinct runs or conversations explicit.
2. **Make time and aggregation semantics explicit.** Specify event time versus completion or ingestion time, range boundaries, time zone and refresh lag. Decide how late usage, corrections, deleted source data and changing ownership revise reports. Percentiles cannot be safely obtained by averaging per-group percentiles; use underlying observations or a documented mergeable approximation. Distinguish no matching records from unknown, partial, suppressed, unavailable or stale data.
3. **Govern custom categories and quality measures.** If administrators can create request categories or measures, define namespace, owner, scope, allowed values, descriptions, versions and effective dates. Specify who or what classifies a request, whether categories can overlap, how unclassified/ambiguous cases appear, and whether reclassification changes historical reports. Model-generated labels need confidence/uncertainty and review where appropriate; do not silently infer department, sensitive attributes or business intent from prompts.
4. **Save a reproducible view definition, not authority.** A saved view should record its versioned measures, dimensions, filters, time basis, chart and provenance; show whether the range is fixed or relative. Decide personal versus shared ownership, edit and export rights, and what happens when a measure or category changes or disappears. Re-evaluate the **current viewer's** authorization at query and drill-down time; a saved link or the author's former access must not grant access. State how global, view and widget filters combine, including any override.
5. **Protect aggregates and drill-downs.** Apply tenant and resource authorization server-side before aggregation, and independently authorize links, underlying records and exports. Decide separate permissions for operational, finance, quality, personal and sensitive content views. Address small groups, overlapping/differencing queries, stable pseudonyms and repeated exports; suppressing a name alone does not anonymize usage. Keep audit records for privileged report/configuration and export actions as policy requires.
6. **Bound query and storage cost.** Limit supported dimensions, date ranges, grouping combinations, execution time, export size and concurrency according to policy; surface timeout, truncation and stale-cache states. Use indexed or pre-aggregated data where justified, with provenance and a documented refresh/rebuild policy. Avoid placing user IDs, raw prompts, URLs or unbounded business labels in metric-series attributes: [OpenTelemetry's cardinality guidance](https://opentelemetry.io/blog/2026/cardinality-limits-in-opentelemetry/) explains the operational risks. Use appropriately protected records or traces for necessary high-cardinality drill-down.
7. **Separate reporting from control.** Analytics can show budget burn, quality trends or backlog, but cached reports must not become the authority for real-time budget enforcement, authorization or audit. A score trend is not an automatic release/rollback decision; define any alert and action policy separately. Make charts keyboard/screen-reader accessible and provide usable table equivalents.

### 5. Possible integration and acceptance checks

If SD-12 later allows it, [Langfuse custom dashboards](https://langfuse.com/docs/metrics/features/custom-dashboards) document saved widgets over traces, observations and scores, with filters, grouping and CSV export. Its guide also says a widget's environment filter can override the dashboard environment selector. That is a useful reminder to display effective filters per widget. It does **not** establish that a deployment's Langfuse permissions, data retention, event coverage or financial estimates satisfy our requirements; verify the deployed version and access model. A Backstage-hosted or other authorized read surface remains an alternative.

**Acceptance scenarios to refine:**

- A run has two tool attempts and three quality results: verify its known model cost is counted once, while each measure uses its own population.
- A user moves teams midway through a reporting window; another user belongs to two groups. Verify the selected ownership-time rule and a non-duplicated total.
- Open a saved view after the author's access is revoked, change a global filter, drill into a widget and export it. Verify the effective filters, viewer authorization and export policy at every step.
- Compare two periods with a late-arriving usage record, unknown price, missing evaluator results and a low-volume group. Verify freshness, coverage, suppression and honest partial/unknown labels.
- Compare run wall time against overlapping child operations and human-approval wait; verify the chosen duration and aggregation do not imply that parallel times add up to elapsed time.

### 6. Decisions to carry into requirements

| Topic | Existing direction | Decisions or requirements to resolve |
| --- | --- | --- |
| Analytics scope | `3.6.PL-10`, `3.7.PL-08/10/11` | Launch measures and audiences; saved views versus existing host dashboards; source-of-truth and data freshness. |
| Dimensions and quality | SD-20; Pass 13 | Category/measure ownership, classification, versions, grain, sampling and coverage; historical attribution. |
| Access and integration | `3.7.PL-04/06/17`, SD-12, SD-14 | Aggregate/drill-down/export permissions, inference safeguards, retention, query limits and any vendor integration. |

---

## Pass 15: Planned Roadmap - Expert Review

### Executive summary and review basis

As of **2026-11-30 UTC**, Open WebUI lists [expert review](https://docs.openwebui.com/roadmap/#expert-review) as **planned**: assign conversation samples to subject matter experts, use shared criteria, capture failures and expected answers, and compare human judgments with automated checks. The roadmap does not describe the final assignment, evidence, privacy or adjudication design or a release date.

This would be useful for calibrating automated evaluators and finding errors that ordinary feedback cannot diagnose. Our [evaluation discovery](../discovery/07-nfrs-security-observability.md#L84) already proposes human review before promoting low-scoring production traces to offline datasets, but it does not establish a complete expert-review product or its launch scope. **SD-20** leaves online evaluation and the continuous evaluation loop open.

I recommend treating expert review as a separately authorized **quality-assessment workflow**, potentially reusable across offline and online evaluations. It is not the same as approving a pending action, correcting a live conversation, or authorizing data for training. This pass is a documentation review, not evidence that the feature exists in Open WebUI or that any proposed process is implemented in our platform.

### 1. Open WebUI context and related discussions

Its existing [evaluation guide](https://docs.openwebui.com/features/administration/evaluation/) describes end-user ratings and a comparative leaderboard, not the roadmap's expert assignment and shared-rubric workflow. The pinned [feedback handler](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/src/lib/components/chat/Messages/ResponseMessage.svelte#L520) fetches a chat and includes it in a feedback snapshot. Pass 9 explains why ratings, comparisons and snapshots have different meanings and risks.

- [Discussion #22620](https://github.com/open-webui/open-webui/discussions/22620) requests configurable feedback-reason categories, including missing context and retrieval errors. Such feedback can identify examples for review, but it is not itself a domain expert's structured assessment.
- In [discussion #28455](https://github.com/open-webui/open-webui/discussions/28455), contributors raised the retention and privacy implications of duplicating conversation snapshots alongside feedback and proposed making the snapshot optional. This historical proposal is not evidence that a particular setting is now available. It illustrates the need to govern review copies and source records separately.
- [Discussion #19302](https://github.com/open-webui/open-webui/discussions/19302) describes a user's difficulty evaluating an assistant with attached knowledge. It is an unanswered historical integration report, not a current compatibility finding; reviewers need enough authorized context to judge what the assistant actually saw.

### 2. How this fits our plans

| Mechanism | Existing direction | Distinction |
| --- | --- | --- |
| User or operator feedback | `3.6.UR-05` mentions feedback tied to a run and revision, with scope clarification needed. | A voluntary rating or comment is a useful signal, not necessarily an expert label or a representative sample. |
| Offline and online evaluation | `3.7.PL-16` proposes offline golden datasets and trajectory replay; `3.7.UR-03` / SD-20 leaves production evaluation open. | Expert review can improve and validate either, but neither item commits us to assignment queues, adjudication or a review UI. |
| Run inspection and evidence | `3.6.PL-05/16` proposes run inspection and authorized trace links; CD-09 confirms tracing. | A trace link is not a guarantee of complete or readable evidence. Review may need an authorized response, source revisions, tool outcomes and independent verification. |
| Runtime human approval | `3.6.PL-03` proposes authorized, idempotent approval resolution and separation of duties where required. | An approval decides whether a particular pending action may proceed; an expert quality review assesses a sample, often afterward. A review label must not approve or resume a workflow. |
| Data governance | `3.7.PL-04/06/17` and SD-14 cover proposed redaction, access and retention controls and unresolved regulated-data posture. | Review assignments, labels, corrections and evidence copies are additional protected data with their own lifecycle. |

### 3. Recommended workflow if adopted

1. **Select and assign.** Allow an authorized coordinator to select eligible historical cases, user-reported issues or samples from a defined monitoring cohort; record why and how each was selected. Route only to reviewers authorized for the tenant, source and purpose, with appropriate subject expertise and any required conflict-of-interest rules. Recheck permissions when evidence is opened and when a review is submitted. An unavailable expert or denied evidence should leave a case pending, reassigned or explicitly blocked, not automatically passed.
2. **Pin the subject and criteria.** A case should reference the specific response/run occurrence, relevant workflow and model revision, available evidence and a versioned rubric. Show what was available at the time, what has been redacted or is no longer available, and whether later evidence or a later policy is being applied. Reviewers must be able to mark a criterion **not applicable, insufficient evidence or unable to judge**, rather than guessing.
3. **Record an assessment, not just a score.** Capture criterion-specific verdicts, a reason or error category, relevant evidence references, reviewer identity and time, and an optional corrected answer or acceptance criteria. Preserve the original response and prior assessments. A correction can be a set of acceptable properties or multiple valid answers, not necessarily one canonical sentence; it remains a reviewer proposal until the relevant review and promotion process accepts it.
4. **Support independent review and disagreement.** Where stakes justify it, assign the same case to multiple reviewers, optionally hiding other assessments and automated scores until each submits to reduce anchoring. Preserve individual labels and reasons; route substantive disagreement for adjudication by an authorized person without overwriting the original judgments. Record the adjudicated result and its rationale separately. Agreement is useful evidence, not proof the reviewers are right.
5. **Compare like with like.** Pair human and automated results for the same subject occurrence, criterion, evidence, applicable rubric and version. Report unmatched, skipped, inconclusive and failed cases separately. For categorical checks, inspect the confusion matrix and false-positive/false-negative cases, not just overall agreement; include sample counts, uncertainty and relevant cohorts. If the judge and reviewer saw different evidence, label that difference rather than treating it as a clean disagreement.
6. **Keep selection bias visible.** A queue containing only failed, flagged or disputed cases is useful for debugging but cannot estimate overall error rates. Consider a separately identified random or otherwise representative baseline alongside targeted high-risk and disagreement samples; record selection probabilities where available. Reviewers and rubrics should be calibrated on representative examples, and findings should be interpreted with the sampling and available evidence in mind.
7. **Protect review data.** Minimize evidence and excerpts; verify permissions independently for the case, linked source documents and any attachments. Apply tenant isolation, retention, deletion/hold policy and audit to assignments, annotations, corrected outputs and optional snapshots. Consider whether restricted content can be reviewed at all, by whom and where; revocation or deletion may make a case unreviewable. Safe rendering and export controls apply to reviewer-authored text too.
8. **Improve checks through a governed loop.** Use adjudicated examples to propose rubric or evaluator changes, then test on separately held-out and refreshed cases rather than claiming success only on examples used for tuning. Track evaluator, rubric, model and dataset versions and re-check after changes. Promoting a reviewed production case into an offline dataset requires a separate authorized decision, data minimization, provenance and lifecycle review; it does not automatically permit fine-tuning, sharing, prompt changes or deployment.
9. **Bound the work.** Provide accessible, manageable queues, assignment/reassignment and explicit state for pending, in progress, submitted, adjudication and closed/blocked cases. Consider reviewer capacity, duplicate assignment and concurrent edits; retain a clear history and surface failures. Review work can be asynchronous and should not delay a user's response unless a separate, explicitly authorized runtime approval requires it.

### 4. Potential integration and checks

If SD-12 later allows Langfuse, its [annotation queue guide](https://langfuse.com/docs/evaluation/evaluation-methods/annotation-queues) describes score configurations, queue-level user assignment, scores and comments on traces, observations or sessions. Its [score analytics guide](https://langfuse.com/docs/evaluation/scores/score-analytics#human-vs-ai-annotation-agreement) describes comparing matched human and automated scores. Its [corrections guide](https://langfuse.com/docs/observability/features/corrections) describes one corrected output per trace or observation.

Those features are useful references, not proof they meet our tenant/resource authorization, independent multi-reviewer labeling, adjudication, evidence retention or correction-history needs. In particular, a single editable corrected output is not automatically a record of multiple reviewers' independent corrections. Verify the deployed version and access model before choosing an integration; a platform-owned or host-provided review surface is also possible.

**Acceptance scenarios to refine:** two authorized experts independently assess a grounded answer while the judge's score is hidden; they disagree and an adjudicator records a reason without erasing either judgment. Then test a case whose source document is deleted or access revoked, one with an incomplete trace, and a corrected answer containing sensitive data. Verify explicit insufficient-evidence/blocked states, authorization at each access, governed retention, no live approval or automatic dataset promotion, and honest matched-versus-unmatched reporting.

### 5. Decisions to carry into requirements

| Topic | Existing direction | Decisions or requirements to resolve |
| --- | --- | --- |
| Expert-review scope | `3.7.PL-16`, `3.7.UR-03`, SD-20 | Whether review queues ship; offline versus production cases, reviewer roles, selection and capacity. |
| Evidence and judgments | `3.6.PL-05/16`, `3.7.PL-04/06/17`, SD-14 | Authorized evidence, versioned rubrics, multiple judgments, adjudication, corrections, retention and deletion. |
| Calibration and integration | SD-12, SD-20, SD-21 | Human/judge comparisons, held-out validation, dataset promotion and vendor/host integration without changing runtime approval or release authority. |

---

## Pass 16: Planned Roadmap - Regression Testing

### Executive summary and review basis

As of **2026-11-30 UTC**, Open WebUI lists [regression testing](https://docs.openwebui.com/roadmap/#regression-testing) as **planned**: maintain versioned cases derived from conversations and expert corrections, compare a proposed model or prompt against the current configuration, and identify quality, latency and cost changes. The roadmap does not specify the final dataset format, comparison method, security model or release date.

This aligns closely with our proposed offline evaluation direction, and is useful beyond model and prompt changes: workflow, tool, retrieval, skill and environment changes can also alter agent outcomes. **`3.7.PL-16` already proposes trajectory replay and golden datasets for launch**, but the detailed dataset lifecycle, comparison UI and release policy are not thereby settled. Production evaluation remains open under SD-20; staged release and rollback governance remain open under SD-21.

The central recommendation is to compare a **candidate with an explicitly approved baseline on the same eligible cases and evaluation criteria**, while retaining per-case evidence, incomplete results and resource costs. This is a proposed design for requirements refinement, not evidence that Open WebUI or our platform has implemented it.

### 1. Upstream context

Open WebUI's current [evaluation guide](https://docs.openwebui.com/features/administration/evaluation/) describes user ratings, comparison with sibling responses and an Elo leaderboard. That is not the same as a versioned, repeatable pre-release regression suite with expert corrections. The guide mentions future use of rated-chat snapshots for fine-tuning; a rating or snapshot must not be interpreted as permission for training or reuse in our platform.

[Discussion #35134](https://github.com/open-webui/open-webui/discussions/35134) requests an opt-out from model fallback for presets validated against a particular base model. The author reports a simulated-provider test where global fallback selected another model after the original disappeared. This is a specific community report and proposal, not proof of the behavior of our system or of every Open WebUI release. It illustrates why an evaluation should record the **resolved provider and model**, not just a requested alias, and why an unexpected fallback must not silently count as a comparison of the intended configurations. An exact-phrase search of Open WebUI discussions for regression testing did not reveal a separate roadmap design specification.

### 2. How this fits our plans

| Area | Existing direction | What needs refinement |
| --- | --- | --- |
| Offline quality tests | `3.7.PL-16` proposes scripted trajectory replay and golden datasets; [discovery](../discovery/07-nfrs-security-observability.md#L84) proposes synthetic and production-derived cases and graders. | Case curation, comparison and release policy need definitions. Promptfoo and DeepEval are proposals, not established dependencies; dataset counts in discovery are examples, not agreed thresholds. |
| Deterministic reliability | `3.7.PL-15` proposes scripted models, fault injection and deterministic fixtures; `3.2.PL-14` proposes Temporal history replay in CI. | Temporal replay checks workflow-code compatibility with recorded histories, not whether a new model produces better answers. Scripted trajectories check behavior under fixtures, not a live model's quality. Offline live-model evaluations are separate and may vary between runs. |
| Revision identity and routing | `3.1.PL-05` proposes immutable agent/workflow revision identity; `3.3.PL-02` proposes logical model tiers with failover. | Pin and report all relevant resolved configuration, not just the logical tier. Identical identifiers do not guarantee a provider has not changed a hosted model. |
| Production learning and reviews | [Discovery](../discovery/07-nfrs-security-observability.md#L236) proposes feedback-to-dataset promotion; `3.7.UR-03` / SD-20 leaves online evaluation open. Pass 15 discusses expert review. | Carefully approved historical cases can be useful offline even if continuous online evaluation is not adopted. Neither a rating nor an expert correction automatically becomes a test or a training example. |
| Governance and integration | `3.7.PL-04/06/17` propose access, redaction and retention controls; SD-14 covers regulated-data posture, SD-12 Langfuse's role, and SD-21 release governance. | Decide who can curate, run, view and approve comparisons, where evidence may be processed, and which results can block or inform promotion. |

### 3. Recommended requirements if adopted

1. **Curate versioned test cases.** A case should identify the task and multi-turn input, expected properties or acceptable outcomes, relevant fixtures and context, applicable assertions, ownership, risk/category and provenance. Include ordinary tasks as well as known failures, adversarial inputs, permissions and degraded dependencies. Expert corrections can supply reference outcomes or acceptance properties, but may be incomplete or disputed; review them before inclusion. Pin an immutable suite revision and stable case identifiers for each run, including changes to inputs, references or required-case membership.
2. **Govern production-derived material.** Require a separately authorized curation decision, purpose and provenance for each source and correction. Minimize and review prompts, attachments, retrieval context, tool outputs and reference answers before they leave the source boundary. Redaction alone does not guarantee anonymization or permission to export; apply tenant/resource access, approved destinations, retention, deletion and holds to datasets, copies, experiment outputs and evaluator traces. If a source or permitted copy is deleted or access revoked, follow policy for dependent cases and mark affected comparisons incomplete or no longer reproducible rather than silently retaining disallowed content. Dataset access is not permission to fine-tune or share it.
3. **Record comparable run manifests.** Record the suite and case revisions, approved baseline, candidate and agent/workflow revisions, prompt and skills, model/provider requested **and resolved**, parameters and fallback, tool schemas, retrieval/index and context fixtures, environment, harness and evaluator/rubric versions, execution mode and time. Record unavailable or mutable version information explicitly. Pin dependencies where possible; model aliases, remote services and stochastic generation mean a manifest enables investigation, not guaranteed reproduction.
4. **Separate replay modes and contain side effects.** Use Temporal history replay for determinism compatibility and scripted model/tool fixtures for repeatable contract and security checks. A fresh live-model run is needed to evaluate a model or prompt change; it is offline relative to the user workflow but can still call external services. Use isolated test identities, approved egress and controlled datasets. Stub or sandbox writes, external notifications, schedules and other side effects; reauthorize all calls and never reuse production credentials or replay a production write merely because a trace contains one. Record simulated versus live behavior and recognize that mocks do not prove real integration behavior.
5. **Compare like with like.** Pair results by stable case and pinned suite, input/context and evaluator versions, holding unrelated settings constant where practical. Run incumbent and candidate in comparable environments and windows; record timing and any drift. If a provider, fixture, expected result or evaluator changes, flag the difference and, where possible, re-run or re-score **both** configurations under the same conditions. If a baseline model is unavailable or a fallback occurs, mark the intended comparison incomplete or explicitly identify a separately reviewed comparison; do not silently substitute it. Maintain an explicitly approved baseline and record known accepted failures rather than automatically promoting the latest run.
6. **Show outcomes, not just averages.** Report per-case baseline and candidate outputs, relevant trajectory and evidence, criterion verdicts and reasons: improved, regressed, unchanged or inconclusive. Define those labels against the same rubric and account for repeated runs; a single stochastic pass/fail flip need not prove a durable improvement or regression. Show required-case counts, missing, skipped, duplicate, error and inconclusive results separately. An average improvement must not hide a regression on an authorization or other critical case. Deterministic checks should establish objective properties; calibrated judges and human review can assess semantic quality, but neither a judge's explanation nor an exact-text match alone proves correctness.
7. **Measure variation and cost honestly.** Specify the number of trials, pairing, pass criteria and decision thresholds in advance, with sample counts and uncertainty appropriate to the data. Segment meaningful cohorts and investigate instability rather than rerunning failures until they pass. Define latency boundaries, timeouts, retries and whether queueing is included. Report provider/model usage and pricing basis, currency and time, and separately identify evaluation/judge and infrastructure costs where available. Include failures, retries and both baseline and candidate runs; unavailable usage or prices are **unknown**, not zero, and estimates are not invoices.
8. **Separate evidence from release authority.** If CI gates are adopted, define critical absolute requirements, allowable baseline-relative changes, incomplete-result behavior and authorized exception/override processes before evaluating a candidate. Missing required cases or failed graders should not become passes; a provider outage needs an explicit blocked/inconclusive or authorized exception path. A test pass does not itself approve a deployment, resume a workflow or replace runtime authorization. Retain the decision, baseline and rationale, and keep held-out or refreshed cases for evaluator calibration rather than tuning indefinitely against the release suite.

### 4. Possible integration and acceptance scenarios

If SD-12 permits Langfuse, its [datasets documentation](https://langfuse.com/docs/evaluation/experiments/datasets) describes cases created from traces and [SDK experiments](https://langfuse.com/docs/evaluation/experiments/experiments-via-sdk) using local or hosted datasets. Its [comparison guide](https://langfuse.com/docs/evaluation/experiments/compare-experiments) recommends the same dataset and evaluator definitions, an approved baseline and per-case inspection; its [CI guide](https://langfuse.com/docs/evaluation/experiments/experiments-ci-cd) describes explicit release policies and missing-result handling. Local dataset inputs do not mean results remain local: the SDK guide says experiment data is sent to the configured Langfuse instance. These are integration references, not proof of our tenant authorization, lifecycle or sandbox requirements; verify the deployed version and data flows before adopting them.

**Acceptance scenarios to refine:** compare an incumbent and a new prompt on the same versioned multi-turn cases, including an independently verified tool outcome; one critical case worsens while the aggregate improves. Then exercise a missing case, unavailable evaluator, denied source document, unexpected model fallback, provider timeout and unknown cost. Verify per-case evidence and incomplete states, no real write or unauthorized export, no silent fallback or passing gate, and an auditable baseline and release decision. Repeat a nondeterministic case enough to expose variability under a predefined policy; check Temporal replay separately against an incompatible workflow-code change.

### 5. Decisions to carry into requirements

| Topic | Existing direction | Decisions or requirements to resolve |
| --- | --- | --- |
| Dataset and curation | `3.7.PL-16`, `3.7.UR-03`, SD-20 | Suite ownership, permitted historical sources, expert-review promotion, case versions, coverage, held-out sets and whether any dataset UI ships. |
| Execution and evidence | `3.2.PL-14`, `3.7.PL-15/16`, SD-14 | Modes and isolation, model and environment identity, safe data destinations, retention, deletion and access to cases and results. |
| Comparisons and release | SD-12, SD-21 | Baseline approval, repeat counts and thresholds, critical-case gates, cost/latency definitions, incomplete-result policy, authorized exceptions and tool integration. |

---

## Pass 17: Planned Roadmap - Integrated Fine-tuning

### Executive summary and review basis

As of **2026-11-30 UTC**, Open WebUI lists [integrated fine-tuning](https://docs.openwebui.com/roadmap/#integrated-fine-tuning) as **planned**. It describes preprocessing conversations and ratings into a ready-to-train package. It does not specify the final dataset formats, permitted data, training service, deployment flow, privacy controls or release date. A package is not itself a trained, evaluated or deployed model, and improvement is not guaranteed.

This is a plausible later capability for our platform, especially for consistent formats or domain-specific behavior, but I did not find an existing commitment to build a fine-tuning dataset pipeline or training service in the reviewed release scope and discovery notes. I recommend **not making automatic conversation-to-training or integrated training a launch assumption**. First establish a use case and independent evaluations; compare a base model with improved instructions, retrieval or appropriately scoped memory before deciding whether fine-tuning is worthwhile. If we pursue it, dataset preparation, export, training, model registration and release should be distinct authorized steps.

This pass does not change SD-14, SD-20 or SD-21, grant permission to train on customer data, or prescribe a provider. Fine-tuning changes model behavior or weights; retrieval and memory supply governed, updateable context at inference time. They are complementary, not interchangeable.

### 1. Open WebUI context and community notes

- The existing [evaluation guide](https://docs.openwebui.com/features/administration/evaluation/) describes ratings and snapshots for possible future fine-tuning; it describes that use as under development. The pinned [feedback handler](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/src/lib/components/chat/Messages/ResponseMessage.svelte#L520) fetches a chat and includes it in a feedback snapshot. That copy has a lifecycle independent of the original conversation; see Pass 9.
- At the pinned revision, an [admin-only feedback export endpoint](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/routers/evaluations.py#L278) returns feedback records, optionally filtered by model; the [feedback schema](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/models/feedbacks.py#L31) includes the optional snapshot. The [admin UI](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/src/lib/components/admin/Evaluations/Feedbacks.svelte#L191) can download JSON or CSV. This is feedback export, not evidence that the planned curated training package or a training pipeline exists.
- In [discussion #13171](https://github.com/open-webui/open-webui/discussions/13171), a user suggests selecting conversations to prepare data for external LoRA fine-tuning; this is a community idea, not a feature specification or evidence of improved performance. In [discussion #2810](https://github.com/open-webui/open-webui/discussions/2810), a 2024 reply said feedback was not automatically used to fine-tune models. That historical reply does not establish current behavior.
- [Discussion #28455](https://github.com/open-webui/open-webui/discussions/28455) raises the privacy and retention implications of duplicated chat snapshots and proposes an opt-out. It illustrates the problem; the proposal is not proof of a current configuration setting.

### 2. How this fits our plans

| Area | Existing direction | Distinction |
| --- | --- | --- |
| Inference and model routing | CD-06 selects the Vercel AI SDK for platform-owned reasoning; `3.3.PL-02` proposes logical tiers and failover. | Using an independently trained model through an approved provider is an inference concern; it does not imply that the platform trains models or needs a second agent runtime. |
| Retrieval and memory | `3.5.PL-04/05` address retrieval and `3.5.PL-07/08` governed memory. | Retrieved documents and memories can be updated or removed from their stores; changing information encoded in model weights is a different and harder lifecycle problem. Neither mechanism is a substitute for authorization. |
| Feedback and evaluations | `3.6.UR-05` mentions operator feedback with scope clarification; `3.7.PL-16` proposes offline golden datasets. SD-20 leaves online evaluation open. | A satisfaction rating, an expert correction, an evaluation case and a training example have different purposes and permissions. Good evaluation is necessary whether or not online monitoring ships. |
| Privacy and provider policy | `3.3.PL-05` and `3.7.PL-04/06/17` propose egress, redaction, authorization and retention controls; SD-14 covers regulated-data posture. | Training files, derived checkpoints and model artifacts need additional purpose, access, destination and lifecycle rules. A provider's ordinary inference training-opt-out is not approval for an intentional fine-tuning job. |
| Model promotion | `3.1.PL-05` proposes immutable revision identity; `3.7.UR-04` / SD-21 leaves model rollout governance unresolved. | A successful training job produces a **candidate**, not an approved production model; evaluation and release remain separate decisions. |

### 3. What to consider before training

Fine-tuning can be useful for repeated patterns such as structured outputs, domain-specific task behavior or style, but it can also amplify bad examples, reduce performance elsewhere, leak memorized information or become stale. It is not a reliable way to enforce access control or maintain a current, revocable knowledge base. The [OpenAI supervised fine-tuning guide](https://developers.openai.com/api/docs/guides/supervised-fine-tuning) recommends establishing evaluations first and describes examples of desired responses; its [data-quality guidance](https://developers.openai.com/api/docs/guides/fine-tuning-best-practices) notes problems from missing context, inconsistent labels and unbalanced examples. Those are provider-specific recommendations, not guaranteed performance or universal dataset-size requirements.

An [EACL 2026 study](https://aclanthology.org/2026.eacl-long.304/) found unintended memorization in fine-tuning experiments, including sensitive information present only in inputs. The results are not a guarantee of extraction in every model or proof that a particular mitigation is sufficient. They are a reason to minimize **all** training content and evaluate leakage risk, not just inspect desired answers.

Before deciding to train, define the problem, baseline, expected benefit, acceptable risks, representative held-out evaluation and costs. Compare against prompt, model-selection and authorized retrieval/memory alternatives. Do not expect personalization to emerge safely from accumulating every chat.

### 4. Recommended design if pursued

1. **Separate permissions and purposes.** Authorize selection, review, dataset creation, download/export, provider upload, training and deployment independently, scoped to tenant, source, data classification and purpose. A thumbs-up is a satisfaction signal, not proof of correctness or permission to train; a thumbs-down is not a corrected answer. A user's rating does not confer rights over other participants' messages, attachments, retrieved documents, code, tool results or third-party content. Apply applicable contractual, intellectual-property, privacy and organizational requirements, including consent or another applicable basis where required; do not assume one basis fits all cases. Default to no training use unless the required authorization and policy are established.
2. **Curate examples, not raw feedback dumps.** Select bounded, representative examples for a defined task. Preserve source and reviewer provenance, versions, context needed to justify an answer, and any approved correction; exclude incomplete, unverified, misleading or disallowed material. For supervised examples, use reviewed desired behavior, not an unreviewed negative response as the target. Preference training needs valid, comparable chosen/rejected alternatives and an appropriate preference label; a lone negative rating does not fabricate a pair. Review label disagreements, selection bias, duplicate and low-quality cases, outdated facts, tool results, prompt injections and examples that falsely claim actions were completed.
3. **Minimize and transform under policy.** Classify and minimize inputs **and** outputs, remove secrets and unnecessary identifiers, and review attachments and derived content. Redaction reduces risk but does not guarantee anonymization, correctness or permission to train. Preserve only context needed to teach the intended behavior; if safe transformations make the example misleading or unverifiable, exclude it or route it for review rather than silently degrading it. Validate the target method's schema, role ordering, token limits, tool-call relationships and supported modalities before export; flag unsupported parts rather than silently dropping them.
4. **Create a traceable, governed package.** Pin the source and case versions, applicable permissions, transformations, reviewer decisions, target format and schema, exclusions and counts, plus dataset revision and integrity digest. Treat manifests, row-level lineage and generated files as potentially sensitive too. Scope storage and download authorization to the approved tenant and purpose, encrypt and audit as appropriate, and set retention and deletion policies for temporary files, exports, backups and remote copies. A downloaded package can leave platform control: show the destination and obligations, track exports, and do not claim remote deletion without confirmation.
5. **Keep evaluation independent.** Split training, validation and held-out test sets by related conversation, subject or source where appropriate, before transformation or augmentation, so near-duplicates and related turns do not leak across splits. Preserve a separately governed holdout and compare the candidate against the base configuration on the same relevant cases. Include critical authorization/tool-use and prompt-injection tests, quality across affected cohorts, latency, inference cost and privacy probes; report sample counts, uncertainty and failures. Probe with authorized synthetic canaries or approved test data, not by exposing real customer secrets. No test establishes absence of memorization or replaces access controls.
6. **Treat training as a separate optional boundary.** If external or self-hosted training is later supported, approve the destination, base-model and dataset licenses, residency, subprocessors, contractual terms and retention for **training**, not merely inference. Pin the dataset, base model, method, parameters, job identity and training environment where available; record actual provider, status, costs and artifacts. Bound spend and concurrency, protect credentials, support cancellation and report failed or partially completed uploads/jobs honestly. Do not launch training automatically after export or when feedback arrives.
7. **Govern artifacts and deletion after training.** Restrict candidate model weights, adapters, checkpoints and access to inference; record lineage from source and dataset revision to job and deployed model. A later source deletion or withdrawal should prevent future use and trigger a policy-driven review of packages, remote files, checkpoints and affected models. Removing a training row or deleting its source does **not** reliably remove its influence from existing weights; depending on policy and provider capabilities, restrict or retire a model and retrain from an eligible dataset, or record another approved remedy. Track remote actions as pending, confirmed or failed; do not promise selective unlearning, immediate erasure or compliance without evidence.
8. **Release deliberately.** Register and evaluate a candidate separately from production, compare with the current approved model and retain the evidence and decision. Human and policy approval, rollout, rollback and continued monitoring follow the eventual SD-21 decision; a high evaluation score or successful job alone must not auto-promote. Even a customized model must pass normal provider policy, authorization, tool mediation and egress controls at inference.

### 5. Provider example and acceptance scenarios

Provider capability and retention are moving targets. As of the review date, OpenAI's [supervised fine-tuning guide](https://developers.openai.com/api/docs/guides/supervised-fine-tuning) says its fine-tuning platform is winding down, is unavailable to new users, and eligible existing users can create jobs only until the stated deadline or an earlier base-model shutdown. Its [data-controls table](https://developers.openai.com/api/docs/guides/your-data#storage-requirements-and-retention-controls-per-endpoint) separately lists files and fine-tuning jobs as storing application state until deleted and not eligible for zero data retention. This example is not a platform provider choice or a claim about all providers or contracts; verify current endpoint-specific terms and availability before any integration.

**Acceptance scenarios to refine:** a rated conversation includes a restricted attachment and another person's data; a reviewer proposes a correction lacking the original context; related turns appear in both training and holdout; a requested provider denies or partially completes an upload; and a source is deleted after a model was trained. Verify blocked or reviewable states, independent training/export authorization, no cross-split leakage, tracked remote cleanup and an explicit model-retirement or retraining decision. Also compare the candidate against a base model on held-out quality and security cases; a better training score or successful job must not trigger deployment.

### 6. Decisions to carry into requirements

| Topic | Existing direction | Decisions or requirements to resolve |
| --- | --- | --- |
| Product scope | Offline evaluations proposed; no fine-tuning pipeline commitment found | Whether to support curated export, external training integration, self-hosted training or only registration of externally customized models; timing and ownership. |
| Data governance | `3.3.PL-05`, `3.7.PL-04/06/17`, SD-14 | Permitted sources, purpose and authorization, tenant isolation, rights, transformations, lineage, exports, retention and deletion after training. |
| Quality and release | `3.7.PL-16`, SD-20, SD-21 | Evaluation and holdouts, safety/privacy checks, cost budgets, provider eligibility, candidate approval, model access, rollout, rollback and retirement. |

---

## Pass 18: Planned Roadmap - Enhanced Collaboration

### Executive summary and review basis

As of **2026-11-30 UTC**, Open WebUI lists [enhanced collaboration](https://docs.openwebui.com/roadmap/#enhanced-collaboration) as **planned**: people collaborate in a conversation, watch streamed responses, branch and annotate, discuss shared content, mention teammates and follow updates in an inbox. The roadmap does not specify the final concurrency, permissions, discussion-resolution or notification semantics.

Importantly, the current live documentation already describes **some related features**: [shared chats with live replies](https://docs.openwebui.com/features/chat-conversations/chat-features/chatshare/#allowing-replies), [resource comments](https://docs.openwebui.com/features/chat-conversations/chat-features/comments/) and an [inbox](https://docs.openwebui.com/features/chat-conversations/chat-features/notifications/#inbox). The roadmap's planned status should not be read as meaning all of those capabilities are absent. Conversely, those guides do not establish that the full planned experience, including discussion resolution, is complete. Live docs may differ from the pinned source revision; this is a targeted documentation/source review, not a deployed concurrency test.

Our durable sessions, authorized run streams, approvals and Backstage notification proposals are useful foundations, but do **not** by themselves commit us to a shared live-conversation product, resource-commenting system or collaboration inbox. I recommend designing a clear path for authorized team collaboration while keeping its first release and ownership open. A shared session is distinct from the first-party channel product discussed in Pass 5 and from adding Slack or other external clients.

### 1. What Open WebUI describes today

| Capability | Documented or inspected behavior | Boundary |
| --- | --- | --- |
| Shared chats | The [sharing guide](https://docs.openwebui.com/features/chat-conversations/chat-features/chatshare/#allowing-replies) distinguishes default **Clone only** snapshots from **Allow replies**, which takes eligible recipients to a live shared conversation. It describes presence, typing, per-person response ownership, branching and revocation of live access. | This is more than a read-only link, but it does not specify every concurrent-submit, reconnect or side-effect guarantee. The guide says writers can change the shared model, terminal and working folder, and use the chat's terminal; those are consequential permissions, not merely permission to post text. |
| Conversation branches | The [chat guide](https://docs.openwebui.com/features/chat-conversations/chat-features/) describes regeneration branches and independent forked chats. The sharing guide says editing another person's prompt can create a new branch while other participants stay on their selected branches. | The guide distinguishes a branch within a chat from a forked copy. Cloning/forking shared chats also has ownership and settings rules; a copied conversation is not automatically a live view of its source. |
| Comments and anchors | The [comments guide](https://docs.openwebui.com/features/chat-conversations/chat-features/comments/) says comments are off by default, work on chats and several workspace resources, support replies, reactions, mentions and selected passages, and require access to the item. The pinned [anchor schema](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/models/comments.py#L49) records quote, surrounding text, offsets and content hashes. | A comment or reaction is discussion, not an approval. The guide describes editing and deletion but does not document the roadmap's complete resolved-discussion workflow. Anchored text can become stale as content changes. |
| Inbox and access | The [inbox guide](https://docs.openwebui.com/features/chat-conversations/chat-features/notifications/#inbox) lists comment, channel, automation and calendar events and says entries show only while the recipient can still open the item. Its badge counts entries arriving since the inbox was last opened; that is not necessarily a per-item unread contract. | Its separate per-user webhook targets are opt-in. The guide does not establish exactly-once delivery or the planned full follow/preference model. |

The pinned [comment mention endpoint](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/routers/comments.py#L85) filters suggested users through resource access, and [comment subscriptions](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/socket/comments.py#L22) check access when joining and include a revalidation path. These are useful patterns, not proof that all revocation races or notification destinations have been tested.

Related historical discussions illustrate demand rather than current guarantees: [discussion #11281](https://github.com/open-webui/open-webui/discussions/11281) asked for multiple people in the same live chat rather than a shared snapshot. [Discussion #20919](https://github.com/open-webui/open-webui/discussions/20919) requested user/group-limited sharing; a later comment points to available access controls. [Discussion #29552](https://github.com/open-webui/open-webui/discussions/29552) requested targeted channel-mention notifications, while [discussion #28520](https://github.com/open-webui/open-webui/discussions/28520) raised mention-suggestion scope and included differing historical statements about notification behavior. For current documented behavior, use the guides above rather than assuming either discussion describes today's release.

### 2. How this fits our plans

| Area | Existing direction | Additional product/design question |
| --- | --- | --- |
| Session and run | `3.5.PL-11` proposes a durable session linking runs, transcripts, approvals and artifacts; `3.6.PL-19` proposes history, reopening and authorized follow-ups. | Session lineage does not yet define shared membership, branch ownership or multiple simultaneous authors. A conversation branch is not a workflow DAG branch or Temporal rewind. |
| Live updates | `3.6.PL-02` proposes authenticated run SSE and reconnect; `3.6.UR-01` / CF-08 / BD-06 leaves the event protocol and replay contract unresolved. | A run stream alone does not provide collaborative message ordering, presence, a durable transcript or guaranteed token replay. |
| Actions and approval | `3.6.PL-01` proposes authorized lifecycle controls; `3.6.PL-03` proposes authorized, idempotent approval resolution. | Watching, commenting or resolving a discussion must not confer permission to steer, cancel, approve or execute a tool. |
| Access and context | `3.7.PL-06` proposes resource-scoped authorization; `3.5.PL-12` proposes session compaction. | Define actor and audience permissions for shared context, source attachments, summaries and outputs, including changes while a run is active. |
| Attention and integrations | Discovery proposes [notification delivery and target fencing](../discovery/06-backstage-control-plane.md#L874); SD-04 leaves non-Backstage interaction channels open, and SD-22 covers optional mention autocomplete and alert aggregation. | These do not settle a general collaboration inbox, follow model or comment mentions. Alert delivery and a collaboration activity feed need not have identical semantics. |

### 3. Recommendations if shared collaboration is adopted

1. **Define the shared object and permissions.** Give a shared session an explicit tenant, owner or governing group, participants and lifecycle rather than deriving shared identity from one participant's private session. Separate read, comment, post, start/follow up, change model or tools, share, branch, export, steer, cancel and approve permissions. Decide whether participants are invited directly, inherit a group grant or use a link, and make effective access explainable. A read-only link, editable live session and independent fork must be visibly different. Recheck authorization server-side on each action and resource, not just when opening the UI.
2. **Make context and authorship explicit.** Identify each human, agent and model response, branch and run. When someone sends a prompt, bind it to a specific branch head and authorized context snapshot or documented execution-time selection; record relevant revisions and omissions. Make it clear which conversation, attachments, summaries, comments and tool results are actually sent to the model. Comments and private annotations should not silently become model instructions; any deliberate inclusion must treat participant text as untrusted data and check source and provider egress policies.
3. **Resolve simultaneous work deliberately.** Decide whether a branch allows one active generation with a visible shared queue, concurrent runs from pinned heads, or explicit conflict/branch creation. On simultaneous submissions, preserve both accepted messages with a clear order or branch and report stale-head conflicts; never silently overwrite one person's prompt. Define the context cutoff so a late message is not implied to have influenced an already-running response. Use request idempotency and atomic state transitions so retries or reconnects do not launch duplicate runs. Define who may stop or steer each run and how shared budgets, timeouts and side effects are attributed; concurrent model requests can spend and act independently.
4. **Preserve trustworthy lineage through forks.** Show the parent conversation, selected message/revision, copied scope and destination for a fork, and preserve original actor attribution separately from the new copy's owner. Require authorization to copy and disclose the consequences of changing its audience or exporting it. Do not copy credentials, silently expose private attachments or personal Mem0, carry pending approvals into a new run, or re-execute external effects. Decide whether copied content survives revocation or deletion under the applicable policy; lineage is not a substitute for reauthorization.
5. **Protect both actor and audience.** The requesting collaborator's right to read a source is not proof every current or future session participant may see a derived answer. Separately authorize the actor's tool access, provider egress and disclosure to the session audience; when that cannot be established, use an appropriately authorized private result or a non-sensitive status rather than publishing restricted content. Recheck access for downloads, comment targets, search, summaries, inbox links and stream subscriptions. On membership or source changes during generation, define a bounded revocation response, including in-flight tool calls and already delivered content; do not promise to recall copies or undo completed effects.
6. **Keep live delivery and durable state distinct.** Persist accepted messages, branch heads and run state in an authoritative store; use live events as projections. Define event identity, ordering scope, duplicate handling, reconnect cursors, gaps and resynchronization, retention, multi-tab behavior and authorization after revocation. Show queued, streaming, completed, failed and cancelled states, and recover from an expired cursor or partial response without inventing missing text. Presence and typing indicators are ephemeral, may be stale and should be privacy-controlled; they are not proof a person read or approved anything.
7. **Make discussion an independent resource.** Support comments on an explicit response, artifact or workspace-resource revision, with threads, actor attribution, timestamps and a clear open/resolved/reopened state if resolution is adopted. Anchor selections to a revision and a bounded quote/context; on edit, deletion, compaction or replacement, show an orphaned or stale anchor rather than attaching the comment to an unrelated passage. Define who may edit, delete, resolve and reopen; use conflict detection for concurrent edits. Retain appropriate audit history while honoring data deletion, holds and retention. A resolved comment means discussion state changed, **not** that a workflow action was approved or a defect was fixed.
8. **Design a recipient-specific inbox.** Create activity from authorized mentions, replies, follows and relevant status updates with links to the exact accessible object. Scope mention search and notifications to eligible recipients; a mention must not automatically grant resource access. At creation, delivery and opening, enforce recipient and resource authorization; hide restricted titles, excerpts and existence when access is lost. Distinguish read/unread, delivered, muted and resolved states, and define per-user preferences, multi-device synchronization, pagination, retries, deduplication and accessible navigation. Avoid treating “opened inbox” as proof that every item was read unless that is an explicit product decision.
9. **Reuse existing systems without conflating authorities.** Evaluate whether the host Backstage notification facilities can serve the needed inbox and preferences before building another. External Slack/Teams or email delivery, if selected, needs destination approval, egress minimization and retry/idempotency behavior; a delivered external message cannot necessarily be withdrawn. Do not let quiet hours or an activity-feed preference suppress a separately governed critical approval or incident escalation without an explicit policy. Approval cards remain projections of authoritative approval state, with current eligibility checked when acted on.

### 4. Acceptance scenarios to refine

- Two authorized collaborators submit from the same branch simultaneously while another watches a stream; one request retries after a disconnect. Verify the selected ordering or conflict policy, context boundaries, a single run per accepted request, and convergence after reconnect without replaying tool effects.
- A collaborator edits a prompt after a run starts, forks a completed response, and comments on text that is later revised. Verify historical context and original authorship, separate branch lineage, no inherited approval or credential, and an explicit stale anchor.
- A user with access to a private document asks the agent about it in a wider session; another participant loses access mid-stream, and a third receives a mention after access changes. Verify audience-safe output, bounded subscription revocation, no restricted inbox preview, and authorization at every follow-up and download.
- Two reviewers resolve or reopen the same comment while two approvers respond to a separate approval. Verify conflict handling for discussion and a single authoritative approval outcome; neither an emoji nor a resolved comment approves the run.
- A notification arrives twice, an inbox cursor expires, or an external message has already been delivered when access is revoked. Verify deduplication and resynchronization, honest delivery states and no claim that external copies were recalled.

### 5. Decisions to carry into requirements

| Topic | Existing direction | Decisions or requirements to resolve |
| --- | --- | --- |
| Collaboration scope | `3.5.PL-11`, `3.6.PL-19`, SD-04 | Whether to ship first-party multi-user sessions, external collaboration links or both; ownership, invitation, participant roles and shared-session lifecycle. |
| Branches, execution and access | `3.6.PL-01/02/03`, `3.6.UR-01`, `3.7.PL-06` | Concurrent-submit policy, context snapshots, branch/fork semantics, live recovery, audience-safe disclosure, per-action authorization and revocation. |
| Comments and attention | Notification proposals, SD-22 | Supported resource types and anchors, resolution and moderation, inbox/follow/unread behavior, Backstage integration, preferences, retention and accessibility. |

---

## Pass 19: Reference Documentation - Architecture and Operational Contracts

### Executive summary and review basis

This pass starts with Open WebUI's [reference index](https://docs.openwebui.com/reference/), rather than repeating the feature-by-feature review. It examines the referenced environment configuration, API and server-side tool-calling guides, HTTPS, API keys, monitoring and network diagrams, plus the linked API-flow guide. The emphasis is on **contracts and failure modes we can apply to our Backstage/Temporal platform**, not copying Open WebUI's deployment recipes.

The most important additional lessons are:

1. **An API route and a few request fields can change who runs tools, what settings apply, where output appears and which controls execute.** Our API should make these choices explicit and enforce the same policy floor across surfaces.
2. **A client should not have to construct a UI's internal message tree to run a durable agent.** Accept a command, expose its durable run and result, and make live streaming an optional delivery mechanism rather than a prerequisite for agent execution.
3. **Configuration needs an observable owner and precedence.** A typed schema is useful, but operators also need to know which source won, whether a change is durable, when it takes effect and whether replicas agree.
4. **Import and reconciliation are different operations.** A convenient “sync” may delete resources, and a portable-looking export can omit or contain referenced data. Make those effects explicit before applying them.
5. **Proxy, credentials and health checks are part of the end-to-end contract.** TLS termination and an HTTP 200 do not by themselves establish trusted identity, stream delivery, workflow readiness or successful inference.

These are recommendations for subsystem requirements, **not new launch decisions**. Reference pages are live as of **2026-11-30 UTC**; selected source observations are pinned to Open WebUI commit [`926f826eaef6179c092a936eede6c7363e425975`](https://github.com/open-webui/open-webui/tree/926f826eaef6179c092a936eede6c7363e425975). The [API guide](https://docs.openwebui.com/reference/api-endpoints/) warns that endpoints change frequently, and the [API-flow guide](https://docs.openwebui.com/reference/api-flow/) is an unsupported community tutorial originally verified against an older version. No deployment, compatibility test or full configuration-variable audit was performed.

### 1. Reference-area coverage

| Reference area | Material lesson for us | Existing analysis |
| --- | --- | --- |
| [Environment configuration](https://docs.openwebui.com/reference/env-configuration/#important-note-on-configvar-environment-variables) | Persistent and startup configuration can disagree; ownership, provenance, restart and replica behavior need contracts. | Pass 9 covers interface defaults; section 4 below extends this to operator configuration. |
| [API endpoints](https://docs.openwebui.com/reference/api-endpoints/) | Compatible-looking routes and model IDs do not imply identical settings, tool handling, filters or output. | Sections 2–3 below; passes 3 and 7 cover presets and extension seams. |
| [Server-side tool calling](https://docs.openwebui.com/reference/server-side-tool-calling/) and [API flow](https://docs.openwebui.com/reference/api-flow/) | Execution mode, UI message-tree conventions, async acknowledgement and streaming are coupled in ways API consumers must understand. | Sections 2–3 below; passes 1 and 10 cover queues and stream recovery. |
| [HTTPS / reverse proxies](https://docs.openwebui.com/reference/https/) | Browser-to-edge TLS, proxy trust, streaming, request limits and backend reachability are separate concerns. | Section 6 below; passes 8 and 10 cover identity and multi-instance coordination. |
| [API keys](https://docs.openwebui.com/features/authentication-access/api-keys/) | Personal keys, service identity, route restrictions, rotation and human-session assurance have different semantics. | Pass 8; section 6 adds API integration checks. |
| [Monitoring](https://docs.openwebui.com/reference/monitoring/) / [OTel](https://docs.openwebui.com/reference/monitoring/otel/) | Process health, dependency readiness, model availability and end-to-end quality are different checks. | Section 7 below; Pass 10 covers telemetry and fleet recovery. |
| [Network diagrams](https://docs.openwebui.com/reference/network-diagrams/) | Visualize actual origins, destinations and trust boundaries; a host/container network example is not our deployment topology. | Passes 6 and 10; section 6 provides the corresponding platform inventory. |

### 2. Make execution mode and result ownership explicit

The [server-side tool guide](https://docs.openwebui.com/reference/server-side-tool-calling/#the-one-rule-that-decides-your-whole-integration) describes several materially different paths for the same completion endpoint:

| Documented request | Documented result | Architectural lesson |
| --- | --- | --- |
| Native mode with chat/message IDs, streaming and a session ID | Server performs a multi-round loop; the request acknowledges background work, while results go to the chat record and socket. Built-in tool availability also depends on session and permissions. | An acceptance response is not a finished answer; saving a chat, running an agent and streaming events are separate semantics. |
| Native mode with chat/message IDs and streaming, but no session ID | The guide describes a blocking loop that returns `null` after completion; the answer is read from the chat and built-in tools are unavailable. | HTTP completion and a response body still need a clearly documented relationship to the durable result. |
| Native mode without chat/message IDs | Tool calls may be returned for the caller to execute rather than executed by Open WebUI. | Client-owned and server-owned tool execution must not be indistinguishable. A returned tool proposal is not an executed or authorized action. |
| Legacy function calling with selected tools | The guide describes one pre-answer tool round and an HTTP response; it calls this mode unsupported. | A single-call response can be convenient, but does not imply a durable multi-round agent or equivalent capability set. |

The guide also says a caller-supplied `tools` array bypasses Open WebUI's server-side tool resolution, while UI-selected tools, features and machine defaults may need to be supplied explicitly by an API caller. A `temporary:` chat has different socket and persistence requirements from a normal saved chat. These details are **Open WebUI's documented behavior**, not a proposal to adopt its fields or an assertion that all versions behave identically.

**Our plan.** CD-06 selects the Vercel AI SDK for platform-owned inference; `3.4.PL-02` proposes the `CapabilityGateway` as the dispatch boundary, `3.4.PL-04` preflight, `3.6.PL-01` run controls and `3.6.PL-02` authorized streaming. SD-04 leaves additional client surfaces open; SD-09 leaves external MCP scope open. None requires coupling durable execution to a UI socket or recreating Open WebUI's API.

**Recommendation.**

- Define separate, documented contracts for **platform-run workflows/agents** and, only if actually needed, **client-executed model tool proposals**. Identify the executor, permitted capabilities, principal, policy, output and persistence for each. Never interpret caller-provided tool schemas as permission to execute a platform capability or allow a raw provider tool to bypass the gateway. If a capability is required but unavailable or unsupported, return a clear preflight or execution result rather than silently dropping it.
- Let an authorized client submit an intent or follow-up with a stable idempotency key and receive a run/session reference and acceptance state. Temporal owns workflow progression; clients can read terminal status and authorized results even if they never establish a live stream. The control-plane notes propose `202 Accepted`; exact request, response, timeout and retention contracts still need specification. An HTTP connection closing must not by itself imply cancellation.
- Specify polling and terminal states explicitly: accepted, queued/running, waiting for input or approval, succeeded, failed and cancelled as applicable. A non-empty response or an empty list of active tasks is not by itself evidence of successful completion. Distinguish application error, provider error, partial output, cancellation and uncertain external side effect; preserve typed errors and correlation without leaking secrets.
- Treat live deltas as a separate delivery option. Define event ordering, resumption, duplicate/gap handling and snapshot reconciliation under **BD-06**, and make clear which text or artifacts are durable. A blocking convenience API, if offered, should be a bounded view of the same governed run rather than a second untracked execution path.
- Let the server own and validate message/branch relationships. Clients can supply stable IDs and an expected branch head where useful, but should not need to create assistant placeholders or reproduce UI-specific tree internals for ordinary execution. Validate actor, session, branch and concurrent updates; never trust a `sessionId` as authorization.

### 3. Compatible APIs, policy parity and versioned contracts

The [API reference](https://docs.openwebui.com/reference/api-endpoints/#chat-completions) distinguishes its main chat endpoint from `/openai/*` proxy routes: the routes apply different subsets of workspace settings, tools, knowledge and filters. It also says native Anthropic connections can be forwarded directly, bypassing filters, tools and knowledge; a later broad statement on the same page says filters apply to Anthropic requests. Treat the native passthrough note as a documented exception and verify the actual route/version instead of assuming universal parity.

Another subtlety: the reference says direct API `outlet()` filters run by default but **do not rewrite the HTTP response**, and a further completed-chat call can return filtered output. Such behavior is a reason to document exactly which representation is returned and when a hook's effects occur; a post-response transformation cannot protect content already sent. Pass 7 covers hook ordering and streaming in more detail.

**Recommendation.**

- Keep one authoritative **policy and execution contract** below every supported entry point: Backstage UI, API, scheduler or later adapters. Model resolution, data egress, mandatory redaction, tool authorization, approvals, budgets and auditing should apply at the relevant boundaries regardless of route or client-supplied flags. Optional presentation filters are not security controls. A provider passthrough or compatibility route must not be presented as governed agent execution if it bypasses required checks.
- If an OpenAI- or Anthropic-shaped adapter is later justified, publish a **versioned compatibility matrix**: supported operations, model/parameter mapping, client-versus-server tools, streaming and terminal errors, artifacts, usage, persistence and unsupported fields. Fail clearly when a requested safety-relevant semantic cannot be honored; do not silently substitute a different model, execute a different mode or fabricate usage. Compatible inference protocols do not imply compatibility with a provider's agent product or with our workflow API.
- Publish a stable, machine-readable API contract and human guidance for accepted/terminal results, error mapping, pagination, idempotency, async status and authentication. Version and test it against actual handlers and SDK clients in CI; provide a deprecation and migration policy. Development OpenAPI/Swagger availability is not a substitute for a maintained integration contract, and public production schema exposure is a separate security decision.
- Test parity at the **actual boundary**, including UI and headless requests, native and adapter routes, retries and later tool-loop turns. Optional UI defaults should not be the only source of a required agent definition, tool binding, knowledge scope or policy. Record the resolved configuration and any legitimate surface differences.

### 4. Configuration ownership, drift and rollout

The [environment reference](https://docs.openwebui.com/reference/env-configuration/#important-note-on-configvar-environment-variables) describes settings whose persisted values take precedence over later environment changes. Disabling persistence makes environment-derived values authoritative at restart, but the guide warns that some admin UI edits can still appear to work without surviving restart; OAuth settings have a separate persistence switch. In the pinned [config model](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/models/config.py#L117), values are stored per key, with defaults used when persistence is disabled or a row is absent; the disabled-persistence write path updates in-process defaults. That is a useful illustration of configuration drift, not evidence that Backstage uses the same mechanism.

**Our plan.** `3.6.PL-11` proposes typed Backstage configuration for redaction, retention, pricing and provider policy, with invalid critical config failing at startup and mandatory safeguards preserved. Pass 9 separates user preferences from policy. Runtime editable configuration, its source of truth and synchronization are not established by that schema alone.

**Recommendation.**

- Classify settings as deployment-owned, centrally managed policy, optional runtime administration or user preference; state precedence, merge/reset behavior, persistence and whether restart is required. Prefer Backstage's existing configuration mechanisms for deployment-owned settings. Only introduce a mutable settings store when the product has a justified need and an explicit authority model.
- Show an authorized operator the effective **non-secret** value, source, revision, scope and whether it is pending restart or inherited; show secrets only as configured/not configured. If a setting is deployment-owned or read-only, prevent a misleading save rather than accepting an ephemeral edit. Validate critical settings and conflicts before activation, and ensure user options cannot weaken policy floors.
- For any dynamic security setting, define audited authorized changes, revision propagation across replicas, atomicity or partial-update behavior, invalidation/reconciliation after disconnect and fail-closed behavior when current policy cannot be established. Decide which settings are pinned to a run and which are rechecked at each privileged boundary. Do not copy secret values into run history, diagnostic endpoints or configuration-change events.
- Test restart and mixed-replica behavior, missing secrets, malformed values, rollback, restore and recovery from an inaccessible config service. A successful UI save is not proof every worker is enforcing the new revision.

### 5. Declarative import, sync and data portability

The [model API reference](https://docs.openwebui.com/reference/api-endpoints/#programmatic-model-management-export--import--sync) distinguishes additive import from admin-only **sync**, which creates, updates and deletes saved models omitted from the submitted list. Its export can embed some image data, return `null` for a missing profile picture, and retain references to voice-avatar files that must be accessible on the target. A JSON export is therefore not automatically a complete, safe or reversible deployment artifact.

**Our plan.** `3.1.PL-05` proposes immutable agent/workflow revisions and `3.6.PL-11` typed configuration. These do not imply a model-sync endpoint or authorize deletion of unrelated Backstage resources.

**Recommendation.** If import/export or GitOps reconciliation is adopted, define additive versus authoritative scope explicitly; default to non-destructive behavior unless an authorized operator intentionally selects pruning. Require a preview of creates, changes, deletions and dependent references, a scoped owner/tenant and expected revision, validation and audit. Reject incomplete or ambiguous manifests and prevent an empty or partial request from silently deleting unrelated resources. Define what happens to active runs pinned to an older revision and how conflicts and partial failures are recovered; rollback of configuration does not undo external effects.

Make exports explicit about schema version, dependencies, checksums, secret references versus values, embedded assets, missing or inaccessible components and destination authorization. Validate and sanitize imports before use. A reference to a model, tool or artifact does not grant access to it; transferring a copy creates a new privacy and retention obligation.

### 6. Ingress, service identity and network boundaries

The [HTTPS reference](https://docs.openwebui.com/reference/https/#key-configuration-notes) distinguishes TLS, forwarded headers, WebSocket support, SSE buffering, upload limits and timeouts. It says Open WebUI trusts forwarded headers from any peer unless configured otherwise, and documents cookie security settings separately. Its [API-key guide](https://docs.openwebui.com/features/authentication-access/api-keys/) says keys inherit the user's permissions, are stored in plaintext, rotate one at a time and have instance-wide rather than per-key endpoint restrictions; a few account-security routes require a human session. These are documented upstream choices, not recommendations for our credential design.

**Recommendation.**

- Draw the actual deployment's trust and data-flow diagram: browser/client → ingress → Backstage API and stream → Temporal service/worker → `CapabilityGateway` → provider, storage and optional local companion. Include authentication, egress, secrets and telemetry at each hop. Terminating TLS at an edge does not automatically encrypt or authenticate every internal hop.
- Trust forwarded identity, host, scheme and client-IP headers only from configured proxies; strip untrusted inbound equivalents at the edge and validate public origins and redirects. Protect cookies, CORS and CSRF according to the host Backstage deployment and authentication mode. Do not let a client-controlled header select a tenant, actor or internal callback origin.
- Test SSE through the actual proxy for buffering, idle timeouts, reconnect and cancellation; configure body and header limits consistently with upload and normal API contracts. Do not copy Open WebUI's Socket.IO settings, fixed timeout values or local-network recipes into our SSE/Temporal deployment. A transient proxy disconnect is not proof that the durable workflow stopped.
- Prefer Backstage-supported service/workload identity and scoped, revocable credentials for automation where available. If API keys are offered, decide per-credential scope, expiry, rotation overlap, storage, revocation and attribution separately from user standing and human-only approvals. Restrict and redact credentials at every proxy and telemetry hop; recheck current resource permissions and account status. SD-08 remains open for delegated provider credentials.

### 7. Operational checks with honest semantics

Open WebUI's [monitoring guide](https://docs.openwebui.com/reference/monitoring/) distinguishes an unconditional `/health`, `/ready` checking startup plus database and configured Redis, authenticated model listing, and a real completion. The pinned [readiness handler](https://github.com/open-webui/open-webui/blob/926f826eaef6179c092a936eede6c7363e425975/backend/open_webui/main.py#L3198) confirms the first three readiness conditions at that revision. Listing a model does not prove a specific request, credentials, tool chain or provider inference will succeed, and even a successful synthetic completion does not prove every tenant or model is healthy.

**Our plan.** `3.4.PL-04` proposes per-caller capability preflight; `3.2.PL-16`, `3.6.PL-09.1` and `3.7.PL-11` address admission and worker/fleet health. [Discovery](../discovery/07-nfrs-security-observability.md#L170) proposes checking critical dependencies at boot. Pass 10 already covers OTel, capacity and dependency failures.

**Recommendation.** Define distinct process liveness, local readiness, dependency status, worker/task-queue health, authenticated per-user preflight and optional bounded end-to-end synthetic checks. Specify the dependencies that actually block each operation; avoid restarting all API replicas because an optional provider or telemetry collector is down. A provider outage might make one capability unavailable while authorized read-only history still works. Startup connectivity checks must not be mistaken for continuous health, authorization or an inference guarantee.

Run synthetic checks with a dedicated least-privilege identity, approved non-sensitive inputs, bounded rate/cost and read-only or simulated tools. Report provider/model, freshness, latency and unknown or stale status. Monitor user-visible latency through ingress and asynchronous queue delay separately; propagate W3C trace context where appropriate, but keep traces, run authority, usage and audit distinct. Do not export prompts, credentials, URLs with secrets or unbounded identifiers as metric labels.

### 8. Cross-cutting acceptance scenarios and decisions

| Scenario | Expected invariant to refine |
| --- | --- |
| UI and headless clients submit the same approved workflow; one sends a custom tool schema. | Both use the same mandatory policy and resolved agent configuration; client-owned tool proposals cannot become gateway-executed actions without authorization. |
| A client disconnects after acceptance, retries its request, then reconnects to another API replica after a stream gap. | One logical run per appropriately scoped idempotency key; conflicting reuse is rejected, durable status/result remains accessible with fresh authorization, and expired event history produces an explicit resync. |
| An administrator changes an environment-owned setting in a UI, then restarts or routes to a different worker. | The UI prevents or clearly identifies non-durable edits; effective source/revision is visible and policy enforcement does not silently diverge. |
| A partial import is mistakenly submitted as authoritative sync while old runs still reference previous revisions. | Preview and scope prevent unintended deletion; existing runs retain an explicitly defined pinned revision or fail visibly rather than changing behavior silently. |
| A proxy buffers SSE, a provider is down, and SQL remains readable. | Streaming degradation is observable and recoverable; readiness reflects the affected operation without falsely claiming end-to-end health or repeatedly restarting healthy components. |
| A long-lived integration key is rotated or its owner loses access while a run is waiting. | Subsequent actions reauthorize; lost standing does not fall back to broader credentials; outstanding remote effects are reconciled and reported honestly. |

**Decisions to carry forward:** API modes and compatibility, stream/replay contract (**CF-08 / BD-06**), optional non-Backstage clients (**SD-04**), provider and MCP scope (**SD-07/09**), delegated credentials (**SD-08**), config authority and operator diagnostics, import/reconcile ownership, topology (**SD-02**) and regulated-data requirements (**SD-14**). These reference-derived questions supplement the existing passes and do not resolve those decisions.

---

## Pass 20: Reference Documentation - Second-Pass Gaps

### Review basis

This second pass revisits the [reference index](https://docs.openwebui.com/reference/), with a closer look at ingestion and response details in the [API reference](https://docs.openwebui.com/reference/api-endpoints/), selected settings in the [environment reference](https://docs.openwebui.com/reference/env-configuration/), and the monitoring and server-side tool guides. The items below add concrete failure cases to passes 2, 8–11 and 19 rather than revisiting the feature catalog. Live documentation was checked on **2026-11-30 UTC**; no Open WebUI deployment, exhaustive variable audit or platform implementation test was performed.

The highest-value additions are **explicit ingest and batch API outcomes**, **unambiguous usage and citation representations**, and **operational contracts for timeouts, cached health, encryption keys and audit availability**. All recommendations remain candidates for subsystem requirements, not approved launch-scope changes.

### 1. Upload, processing, indexing and batch results are different outcomes

**What the reference says.** [File uploads](https://docs.openwebui.com/reference/api-endpoints/#uploading-files) normally start asynchronous processing: receiving a file ID does not mean extraction and embedding are finished. The documented [status endpoint](https://docs.openwebui.com/reference/api-endpoints/#checking-file-processing-status) distinguishes pending, completed and failed. Adding an unprocessed file to a knowledge base can fail; for batch additions, the guide says a duplicate is reported among failed files while other files can still be added. Its [web ingestion endpoint](https://docs.openwebui.com/reference/api-endpoints/#processing-web-urls-into-knowledge-collections) documents an `overwrite=true` default that replaces existing vectors in the target collection; `process=false` still fetches and extracts the page.

**Our plan.** `3.5.PL-05/06` propose authorized Catalog/TechDocs retrieval and hydration, and `3.6.PL-17` proposes re-index hooks. Pass 2 already recommends versioned extraction, staged publication and reconciliation. These proposals do **not** by themselves establish a general uploaded knowledge-base API.

**Recommendation if ingestion is supported.**

- Return a durable, authorized processing reference and distinguish accepted/uploaded, validated or quarantined, extracted, indexed and available for a particular retrieval path. Specify disabled processing, zero extracted content, partial extraction, failed indexing and deletion separately; completed upload is not “ready for RAG.” Make status readable without requiring an active SSE connection and define retention and retry.
- Define whether each batch is atomic or allows partial success. If partial, return a stable, machine-readable result for **every** submitted item, with success, failure, retryability and any prior committed effects; preserve the distinction between duplicate content, duplicate request and unauthorized access. Retrying failed items must not duplicate already committed items.
- Separate additive writes, replacement of one source, and destructive collection-wide rebuilds in API names and authorization. Require explicit target and expected generation for replacement; stage and validate where feasible before switching readers. Do not silently erase a multi-source collection because one source was refreshed. Fetching without indexing still needs URL/redirect/DNS egress controls, classification and data-retention rules.

**Checks:** upload a file and request retrieval immediately; fail embedding after upload; submit a batch with one duplicate and one valid file and retry it; refresh one URL in a multi-source index; and delete a source while its older ingestion job is delayed. Observe per-item outcome, availability, stale-content suppression and preservation of unrelated sources.

### 2. Source events are data delivery, not merely citation decorations

**What the reference says.** For a plain API completion, the [citation section](https://docs.openwebui.com/reference/api-endpoints/#reading-the-citations-in-the-response) says non-streaming responses may include `sources`, and streaming responses can emit a `sources` frame before the first model chunk. Entries can include the **retrieved text chunks**, metadata and distances; a frame may have no `choices` field, and `sources` is absent when nothing was retrieved. Distance is a retrieval signal, not proof the response is supported.

**Our plan.** Pass 2 calls for versioned evidence and authorized source inspection; `3.6.PL-02` and BD-06 leave the canonical stream and replay mapping to be specified. Pass 18 distinguishes a requester's source access from the shared audience's right to receive derived output.

**Recommendation.**

- Define typed, versioned events for source discovery, actual context inclusion and citations, rather than assuming every stream frame is text. Include stable source/revision identifiers and bounded location/provenance where known; distinguish a candidate, a passage actually sent to the model, and a citation asserted in an answer. Missing evidence is not an implicit success or proof of zero retrieved passages.
- Treat retrieved snippets, metadata, source names, scores and artifact links as potentially sensitive output. Authorize the recipient and destination **before** emitting, persisting, replaying or exposing them; in shared sessions, requester access alone is insufficient. Reauthorize subsequent source opens and downloads, and define revocation behavior for stored events and already delivered data.
- Make truncation, unavailable or partial retrieval and omitted snippets explicit. A stream adapter must preserve or explicitly report unsupported evidence/error events; do not silently drop a non-text frame or expose raw chunks merely because a provider-compatible schema permits them.

**Checks:** a source event precedes the first token; one retrieval branch fails; an audience member lacks access to a returned passage; and a user loses source access before reconnecting. Verify no restricted text appears in live events, replay or previews and that the UI does not claim complete evidence.

### 3. Usage fields and token estimates need units and aggregation scope

**What the reference says.** The [chat API](https://docs.openwebui.com/reference/api-endpoints/#chat-completions) says a tool-loop reply can have `input_tokens`, `output_tokens`, `total_tokens` and `cost` aggregated across calls, while `prompt_tokens` and `completion_tokens` describe the latest call. Its Anthropic-compatible section describes provider-specific cached-input mapping and a separate [token-count endpoint](https://docs.openwebui.com/reference/api-endpoints/#counting-tokens) that can fail if the provider does not support it. The guide also describes best-effort counts on completion. Identically named or similarly named fields therefore cannot safely be summed without their documented scope and version.

**Our plan.** `3.3.PL-03/04`, `3.2.PL-14` and `3.7.PL-08/09` propose per-node usage, rate-card estimates and run budgets. Passes 9 and 11 already cover partial/unknown usage, billable retries and budget reservations.

**Recommendation.** Define a canonical per-provider-call **attempt** record and separate derived run/response totals. Preserve raw provider usage and provenance where policy permits; map each normalized field to its unit, attempt or aggregate scope, provider/model, completeness and price basis. Treat cache-read, cache-write, reasoning and other categories according to the provider's actual inclusive/exclusive semantics, so a subset is not counted twice. Unknown stays unknown even if another field is present.

Label preflight token counts as estimates or provider counts for the **specific rendered request and model** at the time measured; account for tool schemas, later tool results, retries and prompt changes. A successful count does not guarantee a completed call, a final charge or a hard budget ceiling. Compatibility adapters must map usage explicitly rather than mixing a last-call value with a loop total.

**Checks:** a two-round tool loop with distinct usage on each call; a cached-input subset; an omitted provider field; a repeated stream usage frame; and a preflight count followed by an additional tool result. Verify totals and budget decisions without double counting or fabricated zeroes.

### 4. Model-list caches can make connectivity probes misleading

**What the reference says.** The [monitoring guide](https://docs.openwebui.com/reference/monitoring/#level-2-model-connectivity-check) presents an authenticated model list as a provider connectivity check. Separately, the environment reference describes two independent caches: [`ENABLE_BASE_MODELS_CACHE`](https://docs.openwebui.com/reference/env-configuration/#enable_base_models_cache), which has no automatic TTL, and [`MODELS_CACHE_TTL`](https://docs.openwebui.com/reference/env-configuration/#models_cache_ttl), a separate process-local TTL cache. Thus, **when a model list is served from cache**, a successful list response can reflect an earlier provider interaction rather than present connectivity. This is a conditional inference from the documented cache behavior, not a measured result for every deployment.

**Our plan.** Passes 10 and 19 already distinguish liveness, readiness, capability preflight and inference checks. `3.4.PL-04` requires invocation-time checking even after preflight.

**Recommendation.** For any cached provider-discovery or preflight result, expose its source, observation time, freshness and error state to authorized operators. Do not call a cache hit a live provider check. If a live probe is necessary, make its behavior explicit, bounded and separately observable; if it fails, do not overwrite a known recent result with a success-shaped empty list. A catalog of configured models, the set a user is authorized to use, a provider's currently advertised models and a successful inference are different facts. Recheck authorization and required policy at use time, irrespective of cache freshness.

**Checks:** cache a model list, disconnect the provider, probe again, change a user's permission, and restore the provider with a different model list. Verify stale versus live state, refresh errors and invocation-time denial or failure.

### 5. Timeout, retry and cancellation semantics across boundaries

**What the reference says.** Open WebUI documents a [stream idle timeout](https://docs.openwebui.com/reference/env-configuration/#aiohttp_client_stream_idle_timeout) between upstream chunks separately from the total request timeout; an active stream can continue until the total limit, while a stalled one can hit the idle limit first. It also documents a distinct [MCP initialization timeout](https://docs.openwebui.com/reference/env-configuration/#mcp_initialize_timeout) for connection/listing/resource operations, separate from tool-call timeouts. Its [API guide](https://docs.openwebui.com/reference/api-endpoints/#chat-completions) says provider retry headers can be forwarded. The [tool guide](https://docs.openwebui.com/reference/server-side-tool-calling/#gotchas) illustrates different HTTP versus stored-message error surfaces for unavailable machines.

**Our plan.** `3.2.PL-09` proposes retryable versus non-retryable errors; `3.4.PL-07` proposes idempotency and reconciliation. Temporal owns workflow progression. Pass 19 separates client disconnect from run cancellation.

**Recommendation.** Specify distinct deadlines for admission/queueing, connection, provider total and stream-idle time, tool discovery versus invocation, workflow/Activity execution, and human approval waits. Their ownership, start/reset points and cancellation propagation must be explicit; a token heartbeat should not extend an overall deadline unintentionally, and an intentionally suspended approval should not be misclassified as a stalled provider stream.

Classify errors with retryability and safe, bounded retry hints; respect provider `Retry-After` when valid within a capped retry budget, with jitter and fairness. Avoid multiplicative retries across SDK, Activity and gateway layers. For writes, a timeout or cancel may happen **after** remote commit: use provider idempotency or reconcile first, otherwise record an uncertain outcome. Map equivalent failures to typed durable status/events across HTTP and streaming surfaces; preserve provider details only after sanitization.

**Checks:** a provider sends periodic chunks beyond the total deadline; another stalls; a tool server initializes slowly; an Activity times out after an external write commits; and a user disconnects during approval. Verify no false success, duplicate write, runaway retries or accidental cancellation of the durable run.

### 6. Encryption-key and audit availability are recovery dependencies

**What the reference says.** [`WEBUI_SECRET_KEY`](https://docs.openwebui.com/reference/env-configuration/#webui_secret_key) is documented as affecting both sessions and some stored encrypted credentials; replacing an unpersisted key can invalidate sessions and make encrypted tokens unreadable. [`MFA_ENCRYPTION_KEY`](https://docs.openwebui.com/reference/env-configuration/#mfa_encryption_key) can separate authenticator-secret protection, but changing it after enrollment without a migration makes stored secrets unreadable; the guide says startup refuses while MFA is enabled. The [audit file startup check](https://docs.openwebui.com/reference/env-configuration/#enable_audit_logs_file_startup_check) is optional in Open WebUI, and its [audit levels](https://docs.openwebui.com/reference/env-configuration/#audit_log_level) can include request or response bodies. These are upstream examples, not claims about our host's keys or audit implementation.

**Our plan.** `3.7.PL-05` proposes an append-only audit sink; SD-08 / CF-05 leave credential custody and key protection open, and SD-14 covers regulated-data commitments. The [credential discussion](../requirements/RELEASE-SCOPE.md#L4957) already separates credential encryption from workflow payload encryption; Pass 10 calls for coordinated restores and key-rotation overlap.

**Recommendation.**

- Inventory key **purposes and owners**: host session signing, optional credential encryption, workflow payloads, artifacts and audit protection. Reuse host/KMS facilities where appropriate without assuming one shared secret, identical rotation effects or a platform-owned MFA implementation. Record non-secret key identifiers/versions with ciphertext; define old-key availability, rewrap versus re-encryption, rollback, compromise and recovery procedures. Key loss can make a backup unrecoverable even if its database restore succeeds.
- Test authorized restore with the **matching protected key versions**, representative encrypted data and mixed replicas; report decrypt failure and require appropriate recovery or reauthentication instead of silently substituting empty credentials. Balance recovery retention against the need to retire compromised keys and honor deletion requirements. Never put key material or decrypted tokens in Temporal history, configuration diagnostics or audit events.
- Define which operations require durable audit acceptance before dispatch and what happens if audit becomes unavailable **after** an external effect; use the existing protected-audit proposal rather than treating a startup file-open check as an end-to-end guarantee. Record loss or reconciliation status without storing entire prompts, credentials or responses indiscriminately.

**Checks:** rotate signing and encryption keys independently while runs are waiting; restore a backup with a missing old key; make the audit sink unavailable before and after a privileged external write; and inspect audit payloads for synthetic secrets. Verify distinct session/decrypt effects, explicit recovery and honest uncertain outcomes.

### 7. Additional boundary: browser-initiated external resources

The [environment reference](https://docs.openwebui.com/reference/env-configuration/#enable_profile_image_url_forwarding) documents a profile-image endpoint that can redirect the **browser** to an externally stored URL, potentially disclosing client IP, user agent or referrer to that origin. This is distinct from a server-side URL fetch and its SSRF controls.

For any future profile images, previews or externally hosted artifacts, decide whether third-party URLs are permitted at all. Prefer controlled, authorized asset delivery where feasible; otherwise define origin policy, content validation, referrer policy, tracking/privacy notice, caching and safe fallbacks. Do not proxy arbitrary URLs without server-side egress and redirect controls. Test both browser-origin requests and backend fetches with synthetic URLs; validate behavior for shared content and revoked access. This supplements Pass 2's preview guidance and does not imply a new asset product.

### Decisions and reconciliation

| Area | Carry into requirements |
| --- | --- |
| Source ingestion | Whether a managed upload/knowledge service is needed; processing states, partial batch behavior, replacement authority and retrieval readiness under `3.5.PL-05/06`, `3.6.PL-17` and BD-02. |
| Evidence and usage | Event schemas and audience enforcement under BD-06; per-attempt usage normalization, provider mapping and count-estimate semantics under `3.3.PL-03/04` and `3.7.PL-08/09`. |
| Operations | Probe freshness, timeout/retry ownership, key-purpose inventory and audit failure handling under `3.2.PL-09`, `3.4.PL-07`, `3.7.PL-05`, SD-08 and SD-14. |

These are refinements to existing proposals and open decisions, not evidence that the referenced behaviors already exist in our platform or that a launch decision has been made.
