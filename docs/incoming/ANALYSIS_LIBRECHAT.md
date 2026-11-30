# LibreChat Analysis

## Executive summary

LibreChat is substantially more than a ChatGPT client replica: it is a multi-user AI chat application with configurable agents, tools, memory, projects, sharing, and operational controls. It is a useful **product and UX reference**, particularly for memory management, clarification, approval cards, background-work visibility, and connection status. It is not a drop-in architecture for our Backstage agentic workflow platform.

The strongest ideas to carry forward are:

1. **Make memory changes visible where they happen.** Show an inspectable saved/updated/deleted/failed event in the run, with a direct route to manage the memory. The management screen should show scope, recency, usage where meaningful, clear edit/delete controls, and a distinct opt-out control.
2. **Make human interruptions durable, identified, and understandable.** LibreChat's bounded question batches, server-side matching against a stored pending action, and single-winner approval transition are good concrete references for our clarification and approval UX. Our design additionally needs policy-selected approvers and separation of duties.
3. **Treat reconnecting to a stream and recovering execution as different problems.** LibreChat has useful replay, deduplication, and multi-tab UX patterns; its ordinary live generation does not survive the executing process dying. Its separate background Responses path has additional persisted-result and checkpoint recovery with important limits (§12.1). Temporal remains our execution authority.
4. **Give users a coherent activity hierarchy.** Expandable child-agent and tool activity, outcome states, explicit partial results, and access-aware continuation would complement, not replace, our run inspector and workflow DAG.
5. **Expose context and authorization changes honestly.** Project revisions, file readiness, prompt version resolution, schedule preflight, and connection status reveal design details that should be explicit in our run and session contracts.

These are recommendations for the subsequent requirements work, **not approved launch-scope changes**. The [capability map](../requirements/RELEASE-SCOPE.md) mixes proposals with later discussions and contains stale caveats about whether Mem0 ships. The user has decided to use Mem0; managed versus self-hosted behavior and the governance contract still need verification. This review does not recommend replacing Mem0, Temporal, the Vercel AI SDK, Backstage authorization, or `CapabilityGateway`.

## Review basis and limits

- Source inspection used the local LibreChat clone at commit [`4700c44eb77c142b4f9f8b87476924f22890eb39`](https://github.com/danny-avila/LibreChat/tree/4700c44eb77c142b4f9f8b87476924f22890eb39) (`v0.8.9` in its package manifest). Pinned source links below point to that revision; the [live documentation](https://www.librechat.ai/docs) may describe a different revision. Documentation-only observations are labeled as such.
- This is a targeted architecture and product review, not a complete security audit, deployment exercise, benchmark, or claim that all advertised guarantees have been independently tested. A feature's behavior depends on configuration, role permissions, and backend capabilities.
- The main repository's [license](https://github.com/danny-avila/LibreChat/blob/4700c44eb77c142b4f9f8b87476924f22890eb39/LICENSE) is MIT and requires retaining its notice when copying substantial portions. Check individual packages, assets, dependencies, and any separate service before reuse; use the findings as design inspiration rather than assuming every dependency shares that license.
- Existing platform analysis is in the [Oracle RAG review](ANALYSIS_ORACLE_RAG_ARTICLE.md) and [Workflow Builder review](ANALYSIS_WORKFLOW_BUILDER_ANALYSIS.md). This document builds on them rather than treating established recommendations as new discoveries.

## 1. Architecture: what is comparable?

| Concern | LibreChat | Our direction | Implication |
| --- | --- | --- | --- |
| Product | Multi-user chat application with reusable agents and conversation-centered interactions. | Backstage control plane for governed agentic workflows and developer-platform operations. | Borrow interaction patterns, not the assumption that a chat is the whole product. |
| Agent definition | Saved configuration includes model, instructions, tools, versions, subagents, and memory scope ([schema](https://github.com/danny-avila/LibreChat/blob/4700c44eb77c142b4f9f8b87476924f22890eb39/packages/data-schemas/src/schema/agent.ts)). | Immutable workflow/agent revision and governed capability declarations: `3.1.PL-05`, `3.4.PL-01` and `3.4.PL-02`. | A friendly builder and version history are useful; a saved chat-agent configuration is not equivalent to a compiled, durable workflow revision. |
| Runtime | The inspected agent implementation uses `@librechat/agents` and LangChain-facing interfaces; it has its own generation jobs and pause/resume logic ([memory integration](https://github.com/danny-avila/LibreChat/blob/4700c44eb77c142b4f9f8b87476924f22890eb39/packages/api/src/agents/memory.ts), [job manager](https://github.com/danny-avila/LibreChat/blob/4700c44eb77c142b4f9f8b87476924f22890eb39/packages/api/src/stream/GenerationJobManager.ts)). | Temporal orchestrates; the platform-owned reasoning runtime uses the Vercel AI SDK. | Study contracts and edge cases, not a wholesale runtime adoption. LangGraph compatibility is explicitly excluded. |
| Memory | MongoDB/Mongoose key/value entries partitioned by user and optionally agent; the selected partition is formatted into context ([schema](https://github.com/danny-avila/LibreChat/blob/4700c44eb77c142b4f9f8b87476924f22890eb39/packages/data-schemas/src/schema/memory.ts), [methods](https://github.com/danny-avila/LibreChat/blob/4700c44eb77c142b4f9f8b87476924f22890eb39/packages/data-schemas/src/methods/memory.ts)). | Mem0-backed long-term memory plus distinct session, workflow, artifact and audit concerns. | LibreChat's memory panel is a UI reference, **not** a Mem0 adapter or a shared organizational memory implementation. |
| File retrieval | The [RAG documentation](https://www.librechat.ai/docs/features/rag_api) describes a separate RAG API, file chunking, and PostgreSQL/pgvector for file search. | Authorized Backstage Catalog/TechDocs retrieval, with memory governed separately (`3.5.PL-05` and `3.5.PL-07`). | Distinguish files in context, retrieved source passages, and remembered facts; do not infer we need LibreChat's separate RAG service or database. |
| Streaming | [Resumable streams](https://www.librechat.ai/docs/features/resumable_streams) document server-side generation, in-memory streams for one instance and Redis for cross-instance resume. | Authenticated resumable SSE and SQL run projections over Temporal (`3.6.PL-02`, `3.2.PL-12`). | A resumed UI stream is not proof of durable workflow execution, complete audit, or exactly-once side effects. |

## 2. Memory: what LibreChat actually does

### 2.1 Storage and scope

The inspected [memory schema](https://github.com/danny-avila/LibreChat/blob/4700c44eb77c142b4f9f8b87476924f22890eb39/packages/data-schemas/src/schema/memory.ts) has a user ID, key, value, optional agent ID, token count, update time and tenant field. Its [methods](https://github.com/danny-avila/LibreChat/blob/4700c44eb77c142b4f9f8b87476924f22890eb39/packages/data-schemas/src/methods/memory.ts) select one user's shared personal partition or one user's agent partition. **“Shared memory” means shared across that user's chats**, not a shared team knowledge base. An agent-specific partition is also personal to the user, not common to every user of that agent. The [agent integration](https://github.com/danny-avila/LibreChat/blob/4700c44eb77c142b4f9f8b87476924f22890eb39/packages/api/src/agents/memory.ts#L493) resolves the partition from agent configuration.

LibreChat formats all entries in the selected partition for the model, rather than doing semantic memory retrieval. The [user guide](https://www.librechat.ai/docs/features/memory) explicitly says it is not chat-history search and describes a small store injected into each new message. Entry size and optional partition token limits help bound that approach; it would not scale unchanged to our entity memories, operational facts, or potentially large Mem0 collections.

The schema's tenant field is not by itself proof of tenant isolation; actual deployment middleware and every read/write path matter. Our platform must derive tenant, principal, and resource scope from trusted context and enforce authorization before retrieval and mutation, as already proposed in `3.5.PL-07`. Do not copy LibreChat's key/value schema, or infer that its user/agent partition implements our service-owner access rules.

### 2.2 Managing memories

The [memory panel](https://github.com/danny-avila/LibreChat/blob/4700c44eb77c142b4f9f8b87476924f22890eb39/client/src/components/SidePanel/Memories/MemoryPanel.tsx) and [cards](https://github.com/danny-avila/LibreChat/blob/4700c44eb77c142b4f9f8b87476924f22890eb39/client/src/components/SidePanel/Memories/MemoryCard.tsx) provide:

- Search by key/value, filter by personal or agent partition, display the last-updated date, and show token usage when a limit exists.
- Create, inspect/edit, and delete entries, with validation, confirmation, loading state, and success/error notifications ([create dialog](https://github.com/danny-avila/LibreChat/blob/4700c44eb77c142b4f9f8b87476924f22890eb39/client/src/components/SidePanel/Memories/MemoryCreateDialog.tsx), [edit dialog](https://github.com/danny-avila/LibreChat/blob/4700c44eb77c142b4f9f8b87476924f22890eb39/client/src/components/SidePanel/Memories/MemoryEditDialog.tsx), [actions](https://github.com/danny-avila/LibreChat/blob/4700c44eb77c142b4f9f8b87476924f22890eb39/client/src/components/SidePanel/Memories/MemoryCardActions.tsx)).
- Role-based controls for use, read, create, update and opt-out; the [routes](https://github.com/danny-avila/LibreChat/blob/4700c44eb77c142b4f9f8b87476924f22890eb39/api/server/routes/memories.js) authenticate and check permissions on the server. In the inspected routes, deletion uses the update permission rather than a separate delete permission.
- A **Use memory** toggle, if allowed, which [the guide](https://www.librechat.ai/docs/features/memory#turning-memory-off-for-yourself) says stops reference to saved memories and offering the memory tool without deleting existing entries. This is different from deletion. Per-session memory pausing is not established by this global-toggle reference.

The management API's list reports usage for the shared personal pool, not an aggregate over all agent partitions ([route](https://github.com/danny-avila/LibreChat/blob/4700c44eb77c142b4f9f8b87476924f22890eb39/api/server/routes/memories.js#L122)). We should label the unit and scope of any capacity indicator rather than suggest one global quota. A token budget for injected context is not necessarily the same as a Mem0 storage quota.

**Recommendation for `3.6.PL-08` and `3.5.PL-08`:** retain these UX fundamentals but present natural-language memories and actual Mem0 IDs/metadata where supported, rather than forcing users to invent LibreChat-style lowercase keys. Show owner/scope and, if available and authorized, source, creation/update time, effective status, and why a memory can be used. Offer separate views for personal and authorized shared/service memories; do not treat an agent partition as a service-owner policy. Confirm read, create, edit, delete, opt-out and administrator permissions independently on the server. A hidden button is not authorization.

For deletion, distinguish **disabled**, **excluded from future retrieval**, **deletion pending**, **deleted**, **failed**, and applicable retention/hold exceptions. Do not promise that deleting a single memory erases its source transcript, audit history, backups, or every provider copy. The [Oracle review's erasure and race analysis](ANALYSIS_ORACLE_RAG_ARTICLE.md) applies here; the exact suppression mechanism and Mem0 API behavior remain integration decisions. User-facing confirmation should describe the actual scope and eventual consistency.

### 2.3 Creation, feedback, and consent

LibreChat's inline memory tools are `set_memory` and `delete_memory`. The [default instructions](https://github.com/danny-avila/LibreChat/blob/4700c44eb77c142b4f9f8b87476924f22890eb39/packages/api/src/agents/memory.ts#L107) tell the model to use them only when asked to remember or forget; configurable instructions can replace those defaults. The tool validates limits and filters content, and serializes writes within its own tool instance to account for a batch's token usage. That is not evidence of global serialization across requests or processes, nor is a prompt instruction itself a reliable consent or anti-poisoning boundary.

Separately, [configuration documentation](https://www.librechat.ai/docs/configuration/librechat_yaml/object_structure/memory#agent) describes an opt-in background memory agent that reviews a bounded recent message window, potentially saving or deleting memories on its own. It has a bounded wait after the main response; it is not evidence of a guaranteed, durably completed extraction job. Inline and automatic mechanisms must not be conflated.

LibreChat exposes memory action status and details in the conversation ([memory call](https://github.com/danny-avila/LibreChat/blob/4700c44eb77c142b4f9f8b87476924f22890eb39/client/src/components/Chat/Messages/Content/Parts/MemoryCall.tsx)), including failure/cancellation distinctions. This is particularly relevant to **`3.5.UR-05.3`**: after a user explicitly chooses to remember a clarification answer, show the answer independently of the preference write; only claim the preference is saved after confirmation. The inspected [question schema](https://github.com/danny-avila/LibreChat/blob/4700c44eb77c142b4f9f8b87476924f22890eb39/packages/api/src/agents/hitl/askUserQuestionTool.ts#L64) contains question IDs, text, options, and multi-select, but no approved preference-type or remember-answer field. It does **not** solve our proposed consent contract automatically.

For `3.5.UR-05.2`, LibreChat's demonstrated edit/delete controls are ordinary correction, not proof of feedback-driven ranking, automatic fact verification, or a governed self-healing loop. A managed Mem0 feedback integration is a separate capability; its effect and OSS parity must be verified, as discussed in the capability map.

### 2.4 Suggested end-to-end memory interaction

1. A run proposes an allowed, specifically scoped memory, or the user explicitly creates one. For a standing clarification preference, the stored pending question must reference a platform-approved preference type, and the user's remember choice must be separate from the answer.
2. The platform resolves the authenticated tenant and owner, checks current permissions, source/provenance, eligible type, data policy and destination controls before a write or external provider call. A model-provided scope or request alone grants nothing.
3. The run continues with the answer even if an optional preference save fails, while showing **not saved** or **pending** rather than a success-shaped response.
4. The activity item links to the authorized memory view. A later run resolves applicable defaults with explicit user input and mandatory policy taking precedence; preferences never waive authorization or approval.
5. An authorized correction or deletion updates the UI and governed read path; remote failures and pending work remain visible. Concurrent reads/writes, cached copies and resurrection races need explicit design and tests.

This is a platform proposal, not a claim that LibreChat implements the complete sequence. Mem0's managed and self-hosted APIs, metadata, history, consistency, and event/completion semantics must be checked against the selected versions before committing to the UI contract.

## 3. Comparison with the capability map

| LibreChat idea | Existing platform item | Assessment and action |
| --- | --- | --- |
| Searchable memory panel, CRUD, usage and opt-out | `3.5.PL-07`, `3.5.PL-08`, `3.6.PL-08` | **Mostly overlap; specify UX and scope.** Include pending/error/erasure semantics and shared-memory governance, not just a personal key/value list. |
| Inline memory action result | `3.3.PL-16`, `3.6.PL-08`, `3.5.UR-05.3` | **Useful detail.** Link confirmed mutations to management and make pending/failed writes distinct from the run's answer. |
| Per-agent user memory | `3.5.UR-03` | **Design option.** Decide whether agent/workflow identity is an authorization scope, applicability filter, or both. It is not team memory. |
| Multi-question, choice/free-text clarification | `3.3.PL-13`, `3.6.PL-04` | **Overlap with concrete contract detail.** Store question IDs, validate answers against the active action, and retain answers across resume. |
| Tool approval cards and atomic pause transitions | `3.4.PL-05`, `3.6.PL-03` | **Overlap; useful interaction/race patterns.** Do not treat per-chat remembered approval as a substitute for organizational approval policy. |
| Activity groups and child-agent panels | `3.1.PL-03`, `3.2.PL-06`, `3.6.PL-05` | **Useful UX elaboration.** Add a navigable hierarchy and distinguish executed, pending, skipped, failed, and cancelled work; protect sensitive inputs and outputs. |
| Reconnect and multi-tab streaming | `3.6.PL-02`, `3.2.PL-12` | **Overlap with precise failure cases.** Snapshot plus event replay, cursor expiry, deduplication, and terminal recovery need a written protocol. |
| Per-project instructions, files, and conversation grouping | `3.5.PL-11`, `3.6.PL-19`, `3.5.PL-05` | **Possible product gap, not an established requirement.** Evaluate a reusable workspace context separately from a Backstage Catalog entity or durable session. |
| Branch/fork chat and opt out of copied files | `3.5.PL-02`, `3.6.PL-19`, `3.1.UR-01` | **Possible gap.** A new session from a historical point is not a Temporal rewind or a hypothetical workflow fork. Define provenance and policy before adding it. |
| Agent versions and linked prompt versions | `3.1.PL-05`, `3.3.PL-06`, `3.2.PL-08` | **Overlap; dependency-resolution gap to resolve.** Pin the actual instructions, skills, tools and model configuration used by a run; re-check current mandatory policy and access. |
| Deferred tool discovery and MCP connection state | `3.4.PL-04`, `3.4.PL-14`, `3.4.UR-10`, `3.6.PL-07` | **Useful UX and token optimization.** Discovery may narrow already-authorized capabilities; it must not grant new ones or bypass gateway/digest checks. |
| Scheduled-run preflight and standing authorization display | `3.2.PL-18`, `3.4.PL-08`, `3.6.PL-06`, `3.6.PL-07` | **Mostly overlap; strengthen operator UX.** Display next occurrences, blocked reason, authorization expiry, invalidation and recovery. |
| Shareable read-only conversation snapshots | `3.7.PL-06`, `3.6.PL-19` | **Product decision and security boundary.** Sharing is not implied by session history; require audience, data classification, artifact authorization and revocation semantics. |
| Manual context compaction and context usage | `3.3.PL-06`, `3.3.PL-07`, `3.5.PL-12` | **Useful UX option.** Preserve original transcript and report summary failure; distinguish prompt compaction from Temporal recovery and long-term Mem0 writes. |

IDs above are navigation aids into [Release Scope](../requirements/RELEASE-SCOPE.md), not claims that all corresponding proposals are settled or implemented.

## 4. Human questions and approvals

### Clarifications

LibreChat's [Ask User contract](https://github.com/danny-avila/LibreChat/blob/4700c44eb77c142b4f9f8b87476924f22890eb39/packages/api/src/agents/hitl/askUserQuestionTool.ts) supports one to four related questions, distinct IDs, descriptive text, choices, multi-select and free-form answers. Its [resume validation](https://github.com/danny-avila/LibreChat/blob/4700c44eb77c142b4f9f8b87476924f22890eb39/packages/api/src/agents/hitl/resume.ts#L145) validates submitted question IDs and bounded values against the pending action and retains an answer stamp. The [agent guide](https://www.librechat.ai/docs/features/agents#ask-user-and-tool-approval) describes back/next navigation and skip.

For our implementation, persist a server-authored action ID, revision, run identity, question definitions and expiry; validate answers against that **active** record and current responder authority. Bind any remembered preference to an independently approved preference definition, not arbitrary model text. Define skip, partial response, expired question, cancellation, stale tab and simultaneous submission explicitly. A flexible free-text answer should not be silently treated as a validated enum or a standing preference. Record the answer before signaling Temporal, with idempotent delivery/reconciliation.

### Approvals

LibreChat's [approval UI](https://github.com/danny-avila/LibreChat/blob/4700c44eb77c142b4f9f8b87476924f22890eb39/client/src/components/Chat/Messages/Content/ToolApproval.tsx) can present server-allowed approve, reject, edit, or respond decisions; multiple tool calls can be reviewed as a batch. Its [approval lifecycle](https://github.com/danny-avila/LibreChat/blob/4700c44eb77c142b4f9f8b87476924f22890eb39/packages/api/src/stream/ApprovalLifecycle.ts#L72) centralizes legal state transitions with an atomic single-winner resolve/expire guard.

Our additional requirements are materially different: policy must determine eligible approvers and separation of duties, authorize the **specific** responder at decision time, and close or mark the task resolved for other viewers. If edited arguments materially change an operation, revalidate and re-evaluate policy and approval binding before execution. Some policies may require multiple distinct approvals rather than a single winner. Delivery to Temporal and the resulting side effect need idempotency/reconciliation independently of an atomic UI decision.

LibreChat documents optional remembered per-tool approval modes ([agent guide](https://www.librechat.ai/docs/features/agents#ask-user-and-tool-approval)). Treat these as a UX reference only. We must not let “always approve” or a user's standing preference override mandatory organizational policy, separation of duties, credential scope, revocation, or a required per-action approval. The authority of policy remains open under `3.4.UR-05`.

## 5. Activity, subagents, and the run inspector

LibreChat's [subagent guide](https://www.librechat.ai/docs/features/subagents) describes isolated child context, expandable live activity, status, optional background children, guidance, cancellation and parent continuation. Subagents are marked beta in its builder; detached/background options depend on administrator configuration. Children can have their own model, tools and credentials; the guide says access is rechecked when a child starts. The [agent guide](https://www.librechat.ai/docs/features/agents#following-a-long-run) also describes grouped tool activity, status labels and visible partial work.

**What to take:** pair the graph's structural view with a chronological activity tree: workflow run -> node attempt -> child workflow/agent -> tool call -> result/artifact. Provide stable IDs, timestamps, state, retries, safe error messages, cancellation outcome and authorized drill-down. Make explicit when a child is still active, its history was truncated, or its result was not incorporated. Offer deep links to the child and trace when permitted. A collapsed summary should not hide failures or required approvals.

**What not to infer:** a chat activity group is not our workflow DAG, and a spawned chat agent is not necessarily a Temporal child workflow. Do not expose raw chain-of-thought as progress (`3.3.PL-20`); use bounded operational milestones with appropriate redaction. Any model-generated intent label is a description, not verified evidence of what a tool actually did. Parent/child budget roll-up, immutable revision, access checks, cancellation and durable completion should follow our own contracts. See also the [Workflow Builder analysis](ANALYSIS_WORKFLOW_BUILDER_ANALYSIS.md) for graph-specific visualization issues.

## 6. Reconnection, pause/resume, and durability

The [LibreChat stream guide](https://www.librechat.ai/docs/features/resumable_streams) distinguishes a browser disconnect from the generation process dying: the former can reconnect; the latter stops generation. Multi-instance stream resume requires Redis according to that guide. The inspected [job manager](https://github.com/danny-avila/LibreChat/blob/4700c44eb77c142b4f9f8b87476924f22890eb39/packages/api/src/stream/GenerationJobManager.ts) contains bounded early buffering, recovery paths, job identity and terminal-persistence safeguards. These are valuable evidence of the complexity of even an apparently simple reconnect.

For `3.6.PL-02` / `3.2.PL-12`, specify:

- A resource-authorized snapshot and a stream cursor with a defined ordering and replay window; no assumption that a transient token stream is an audit ledger.
- How the client deduplicates replayed events, handles gaps or expired cursors, and reconciles a fresh snapshot with subsequent events without losing or duplicating a terminal state. If lossless replay is unavailable, report the gap and refresh authoritative state.
- Reconnect on another replica, multiple simultaneous viewers, slow subscribers, cancellation during disconnect, worker restart, and authorization revoked while viewing. Re-check access at connection/reconnection and define how active subscriptions respond to revocation.
- Temporal history/workflow state remains execution authority; SQL is a reconcilable product projection. Redis or another transport may support transient fan-out, but does not become an alternative recovery authority merely because it stores stream events.

## 7. Context, projects, forks, and sharing

### Context assembly and compaction

[LibreChat's summarization documentation](https://www.librechat.ai/docs/configuration/librechat_yaml/object_structure/summarization) describes automatic and manual compaction, retention of recent turns, optional progressive trimming of old tool results, and a summary checkpoint while the original transcript remains visible. Failed manual compaction leaves the previous context unchanged and reports why. Its prompt versions can be pinned or follow a production alias; the [prompt guide](https://www.librechat.ai/docs/features/prompts#when-instructions-are-resolved) says links are resolved each turn and that an unavailable linked prompt can result in empty instructions.

**Our recommendation:** expose when compaction occurred, its boundary and whether original source material remains accessible; preserve a navigable authorized transcript and distinguish current-context usage from cumulative run cost. Treat a summary as lossy, untrusted derived data, not an authoritative audit record. Never silently continue without required agent instructions; snapshot or resolve an approved concrete version under an explicit failure policy. Protect policy, required facts, and in-flight tool/approval state when pruning. Compaction is not itself a reason to promote provisional facts into Mem0; see the [Oracle review](ANALYSIS_ORACLE_RAG_ARTICLE.md).

### Projects as a reusable context bundle

LibreChat [projects](https://www.librechat.ai/docs/features/projects) group a user's chats with instructions and searchable files. The documentation says they are personal, not shareable; files have processing/ready/unavailable states, and changes apply to future messages. The [schema](https://github.com/danny-avila/LibreChat/blob/4700c44eb77c142b4f9f8b87476924f22890eb39/packages/data-schemas/src/schema/chatProject.ts) and [update method](https://github.com/danny-avila/LibreChat/blob/4700c44eb77c142b4f9f8b87476924f22890eb39/packages/data-schemas/src/methods/chatProject.ts#L481) include a context revision and optimistic conflict handling.

This suggests a potentially useful reusable **work context** for several sessions: explicit instructions, selected authorized entities/documents, and visible readiness. It is not necessarily a launch requirement or a new tenancy boundary. A Backstage entity already conveys ownership and relationships; a user workspace might span several entities, while a session groups runs. Decide the product need before adding another object. If adopted, record the concrete context revision used per run/turn, enforce current source permissions at use time, distinguish unavailable from empty, and prevent edits from silently changing the meaning of an already approved action.

### Forking and sharing are separate decisions

The [fork guide](https://www.librechat.ai/docs/features/fork) describes copying selected conversation history into a new chat, with choices about branches and attached files. Its “remember” option for a preferred fork mode is an explicit product setting, a useful analogy for defaults—but not a mechanism for saving arbitrary clarification answers.

We could offer **start a new session from this point**, but must define which transcript branch, summaries and artifacts are included, lineage, retention, authorization, and whether attachments are references or copies. A fork must not replay side effects, inherit an approval, reuse another user's credentials, or imply undo. It is distinct from Temporal replay, rollback, and the unresolved hypothesis-fork primitive.

[Shared links](https://www.librechat.ai/docs/features/shareable_links) are documented as read-only conversation snapshots with configurable audience and optional files; the documentation also says edits to already-shared messages can appear without an explicit update. Consequently “snapshot” must not be assumed to mean immutable. For our product, decide whether sharing is needed at all, whether the audience can access every included source and artifact, whether public access is prohibited, what changes after publication, and how revocation, expiry, retention and previously copied content work. A copied session may need a narrower context than the original. Do not assume a link, a project, or access to a shared agent confers access to its underlying sources.

## 8. Tools, skills, and connections

The [MCP guide](https://www.librechat.ai/docs/features/mcp) shows connection status, per-user credentials, reconnection, OAuth and per-tool selection. The [agent guide](https://www.librechat.ai/docs/features/agents#deferred-tools) describes deferring tool schemas and discovering an already-equipped tool by name/description; deferral changes exposure, not permission. It also documents optional programmatic and background tools. The [skills guide](https://www.librechat.ai/docs/features/skills) separates descriptions used for discovery from instructions loaded on invocation, supports explicit or model-selected skills, and allows skills to declare tools. Unlike deferred discovery, LibreChat's documented skill `allowed-tools` behavior can add tools beyond the agent's configured set; see §14.1.

For our platform:

- Add connection and preflight status that distinguishes **needs consent**, **expired**, **unreachable**, **denied**, and **ready**, and identifies the affected capability/account without exposing credentials. A missing required tool should be an explicit blocked/error state, not a confident answer as if it ran.
- Consider deferred schemas only if evaluations show meaningful context/selection benefits; search results must be a subset of the run's approved capabilities. Apply `CapabilityGateway`, descriptor policy, digest pinning, and current authorization at invocation, including tools called from code or children. Schema or server changes require our own change-control policy.
- Skill discovery metadata is untrusted data, not permission to load instructions or grant tools. Approved skill revisions and capability requirements should be checked independently; avoid letting a skill expand the run's authority by declaration.
- Programmatic loops and background calls may save model round trips, but complicate per-call authorization, spend, idempotency, cancellation, rate limits and audit. If considered under sandbox scope `3.4.UR-07`, calls still need to cross the gateway. LibreChat's live inner-call trace is documented as not retained after reload; our required audit cannot depend on a transient UI trace.
- LibreChat documents user-created remote MCP servers and OpenAPI-derived Actions with domain controls. Do not copy self-service registration or mutable remote tool descriptions without our SSRF, trust, approval and supply-chain gates. `3.4.UR-09` remains a separate decision.

## 9. Schedules, external clients, and unattended work

LibreChat's [scheduled chats](https://www.librechat.ai/docs/features/scheduled_chats) are experimental and opt-in. The guide describes schedule cards with next/last run, timezone behavior, skipped overlaps, failure disabling, MCP preflight and an optional time-limited authorization bound to the agent and listed resources. This is a good interaction reference for `3.6.PL-06`: show next occurrences including daylight-saving behavior, why a run was skipped or blocked, credential/standing expiry, who owns it, and how to recover.

Our schedule must be bound to an approved workflow revision and the platform's explicit overlap, catch-up, quota, authorization and credential-re-minting policy. A saved schedule or previous consent cannot expand privileges. Define what happens when ownership, group membership, policy, workflow revision or credentials change and when a paused run cannot be approved. A model-generated response is not evidence an unattended side effect was safely committed.

The [Agents API](https://www.librechat.ai/docs/features/agents_api) is beta and distinguishes remote access from ordinary chat access. Its documented standard synchronous API blocks tools needing approval rather than pausing for an approver; the separate opt-in background Responses path can instead expose an authenticated review flow (§12.1). This is a useful reminder to define a channel's capabilities and **fail closed** when human interaction is unavailable. Our optional non-Backstage channels (`3.6.UR-02`) should use the same host, identities, audit, approvals and gateway rather than creating a separate authority path; protocol compatibility alone does not provide those guarantees.

## 10. Prioritized follow-up decisions and acceptance checks

These priorities indicate **analysis value**, not an agreed release schedule.

### High: specify the cross-cutting contracts

1. **Memory management and status** (`3.5.PL-07/08`, `3.6.PL-08`): define per-scope permissions, opt-out versus delete, mutation notifications, filtering/pagination, source metadata availability, provider failures and deletion progress. Test two tenants/users, lost shared-resource permission, concurrent edit/delete, stale cache, partial remote failure and a memory being used while deletion starts. Verify managed and self-hosted Mem0 behavior; do not promise backend parity without evidence.
2. **Question and preference contract** (`3.3.PL-13`, `3.6.PL-04`, `3.5.UR-05.3`): decide approved preference types, whether a default is advisory or deterministically applied, eligibility and UI consent. Test no checkbox, explicit consent, stale action, unknown question IDs, duplicate submits, denied write, and a failed optional save while the answer still resumes the run.
3. **Approval task lifecycle** (`3.4.PL-05`, `3.6.PL-03`): decide policy authority and approver routing; define single versus multiple approvals, expiry, edited arguments, notifications, revocation and idempotent signal delivery. Test two eligible concurrent responders, requester exclusion, changed permissions, stale cards and process failure between recording and delivery.
4. **Streaming contract** (`3.6.PL-02`): define cursor/replay retention and snapshot handoff. Test disconnection, another replica, slow clients, expired cursor, permission changes and terminal state across a worker outage. Distinguish recoverable workflow progress from unrecoverable ephemeral token fragments.
5. **Dependency/version binding** (`3.1.PL-05`, `3.3.PL-06`): specify concrete versions for instructions, skills, capability schemas and workflow revision at run creation/resume. Test unavailable or changed required dependencies and current mandatory policy changes; never silently replace missing required instructions with an empty prompt.

### Product and usability decisions

6. **Activity tree and partial outcomes** (`3.6.PL-05`): specify node/attempt/child/tool hierarchy alongside the DAG, accessible keyboard navigation, safe details, truncation notices, failures and trace links. Verify a child can fail or complete after the parent view changes without a false success.
7. **Session workspace, fork and share** (`3.5.PL-11`, `3.6.PL-19`): decide separately whether reusable personal/team context bundles, historical forks and externally shareable views are needed. For each, define ownership, lineage, artifacts, permissions, retention, changed source access and revocation before selecting UI affordances.
8. **Operational visibility** (`3.6.PL-06/07`): show schedule preflight, connection/account state, pending consent, authorization expiry and next execution. Test revocation or agent revision change between scheduling and dispatch.
9. **Memory quality feedback** (`3.5.UR-05.2`): decide whether flagging and suppression are required in addition to normal correction, and whether automatic repair is in scope. Test that an incorrect flag does not give an unauthorized user control of shared knowledge, and that suppression behaves honestly while providers or caches are unavailable.

## 11. Source guide

**Pinned source:** [memory schema](https://github.com/danny-avila/LibreChat/blob/4700c44eb77c142b4f9f8b87476924f22890eb39/packages/data-schemas/src/schema/memory.ts), [memory methods](https://github.com/danny-avila/LibreChat/blob/4700c44eb77c142b4f9f8b87476924f22890eb39/packages/data-schemas/src/methods/memory.ts), [memory routes](https://github.com/danny-avila/LibreChat/blob/4700c44eb77c142b4f9f8b87476924f22890eb39/api/server/routes/memories.js), [memory agent/tools](https://github.com/danny-avila/LibreChat/blob/4700c44eb77c142b4f9f8b87476924f22890eb39/packages/api/src/agents/memory.ts), [memory panel](https://github.com/danny-avila/LibreChat/blob/4700c44eb77c142b4f9f8b87476924f22890eb39/client/src/components/SidePanel/Memories/MemoryPanel.tsx), [question tool](https://github.com/danny-avila/LibreChat/blob/4700c44eb77c142b4f9f8b87476924f22890eb39/packages/api/src/agents/hitl/askUserQuestionTool.ts), [resume validation](https://github.com/danny-avila/LibreChat/blob/4700c44eb77c142b4f9f8b87476924f22890eb39/packages/api/src/agents/hitl/resume.ts), [approval lifecycle](https://github.com/danny-avila/LibreChat/blob/4700c44eb77c142b4f9f8b87476924f22890eb39/packages/api/src/stream/ApprovalLifecycle.ts), [project methods](https://github.com/danny-avila/LibreChat/blob/4700c44eb77c142b4f9f8b87476924f22890eb39/packages/data-schemas/src/methods/chatProject.ts).

**Live product documentation:** [memory](https://www.librechat.ai/docs/features/memory), [memory configuration](https://www.librechat.ai/docs/configuration/librechat_yaml/object_structure/memory), [agents](https://www.librechat.ai/docs/features/agents), [subagents](https://www.librechat.ai/docs/features/subagents), [MCP](https://www.librechat.ai/docs/features/mcp), [skills](https://www.librechat.ai/docs/features/skills), [resumable streams](https://www.librechat.ai/docs/features/resumable_streams), [projects](https://www.librechat.ai/docs/features/projects), [forking](https://www.librechat.ai/docs/features/fork), [shared links](https://www.librechat.ai/docs/features/shareable_links), [access control](https://www.librechat.ai/docs/features/access_control), [prompts](https://www.librechat.ai/docs/features/prompts), [summarization](https://www.librechat.ai/docs/configuration/librechat_yaml/object_structure/summarization), [RAG API](https://www.librechat.ai/docs/features/rag_api), [scheduled chats](https://www.librechat.ai/docs/features/scheduled_chats), and [Agents API](https://www.librechat.ai/docs/features/agents_api).

## 12. Second pass: additional findings and corrections

The second pass inspected steering, memory-policy projection, compaction, artifacts, and the documented background and external-channel paths. The items below refine the first pass; they are **recommendations and open questions**, not newly approved launch scope. Live documentation may be newer than the pinned source.

### 12.1 Background Responses have a different recovery contract from live chat

The first pass correctly distinguished ordinary stream reconnection from process recovery, but its wording was too broad if read as covering every LibreChat execution mode. The [live-stream guide](https://www.librechat.ai/docs/features/resumable_streams#limits) says an ordinary generation stops when its process stops. Separately, the opt-in [Background Agent Responses guide](https://www.librechat.ai/docs/features/background_responses) describes:

- A stored background request with `202 Accepted`, a pollable response ID, and an optional idempotency key. A retry without the same key can create duplicate work.
- Transaction-capable storage for durable background responses, and a durable checkpointer for supported approval/question pauses. An in-memory checkpointer is insufficient for those pauses.
- A completed provider result that can remain pending while storage recovers, without intentionally rerunning the provider. A compatible worker must remain available during upgrades.
- An authenticated, owner-only review flow for supported pending actions. Decision acceptance is not execution completion. The [decision implementation](https://github.com/danny-avila/LibreChat/blob/4700c44eb77c142b4f9f8b87476924f22890eb39/packages/api/src/agents/responses/decision.ts) validates a saved action and persists an intent for dispatch.
- A specific recovery limitation: an OAuth handler can be lost on restart even when the prompt remains visible. The documentation describes an unavailable execution-state condition that requires reconciliation, not blindly replaying the action.

**Platform implication (`3.2.PL-12`, `3.2.PL-17`, `3.6.PL-01/02/20`):** Distinguish *request accepted*, *execution admitted*, *waiting for human/reauthorization*, *result produced*, *result persistently recorded*, and *terminal state visible*. An API timeout is not proof that no run or external mutation occurred. Where a durable result is required, don't claim completion before the required record is committed; if publication fails after execution, recover publication without rerunning the model or side effect. Expose a reconciliation-required state when the outcome is uncertain.

**Check:** lose the HTTP response after run admission; lose storage after a provider returns; restart during approval and OAuth; revoke authorization during the pause. Confirm that retry identity, current access, progress status and any external outcome are handled separately. This does not imply LibreChat can resume an arbitrary in-flight provider call after a crash.

### 12.2 Steering is an acknowledged lifecycle, not just a signal

The [composer guide](https://www.librechat.ai/docs/features/composer#queue-and-steer-while-a-response-streams) distinguishes **queue** (next turn), **steer** (current run at a safe point), and **interrupt** (cancel eligible in-flight work, keep completed work, then redirect). The [agent guide](https://www.librechat.ai/docs/features/agents#steering-and-queued-messages) says an unsupported interrupt can fall back to steering. Its [steering lifecycle](https://github.com/danny-avila/LibreChat/blob/4700c44eb77c142b4f9f8b87476924f22890eb39/packages/api/src/stream/SteeringLifecycle.ts) guards enqueue against terminal jobs, drains at a tool-batch boundary, and closes/drains the queue on terminalization so a late accepted message is not silently discarded. [Recovery code](https://github.com/danny-avila/LibreChat/blob/4700c44eb77c142b4f9f8b87476924f22890eb39/packages/api/src/stream/SteerRecovery.ts) binds recovery to the original text, attachment IDs and quoted excerpts, not merely a client-supplied ID.

Our [execution proposal](../discovery/02-durable-execution-engine.md) already discusses FIFO, deduplicated signals and safe boundaries (`3.2.PL-05`); the missing detail is the **observable receipt and race contract**. In particular, the control-plane proposal to immediately publish `steered` on dispatch ([notes](../discovery/06-backstage-control-plane.md)) can be read as claiming application before the workflow processes it.

**Recommendation:** show distinct `submitted`, `accepted`, `applied`, `withdrawn`, `rejected` and `too late/unknown` outcomes as appropriate. Bind an idempotency key to the run/generation, actor, mode and normalized payload; a retry with a different payload is a conflict. Define whether unconsumed steers become follow-up messages, stay available for user review, or are rejected when the run finishes; do not silently create a new run without product and authorization rules. A failed interrupt must not be presented as if active work stopped, and a changed mode should be visible.

**Check:** race steer against terminal completion, withdrawal against application, retry against timeout, a stale tab against a replacement run, and interruption against an already-committed external write. Reauthorize attachments and preserve their identity. A receipt proves acceptance/application at its defined boundary, not that every external side effect was cancelled.

### 12.3 A memory hidden by current policy still needs a safe management path

An important LibreChat detail was missed in the first pass. Its [memory projection](https://github.com/danny-avila/LibreChat/blob/4700c44eb77c142b4f9f8b87476924f22890eb39/packages/api/src/memory/protection.ts) reapplies configured content filters to stored memories and marks an entry when selected fields are blocked. Its [addressing logic](https://github.com/danny-avila/LibreChat/blob/4700c44eb77c142b4f9f8b87476924f22890eb39/client/src/components/SidePanel/Memories/address.ts) uses an opaque record ID when a key is hidden, and the [management handlers](https://github.com/danny-avila/LibreChat/blob/4700c44eb77c142b4f9f8b87476924f22890eb39/packages/api/src/memory/handlers.ts) support ID-based update/delete with owner and partition context. This is a pattern for managing a record without returning its prohibited contents; it is not proof that every stored-memory read or every policy is covered.

**Platform implication (`3.5.PL-07/08`, `3.6.PL-08`):** Policy can change after a memory is saved. Allow an appropriately authorized person to see that a record is restricted and request correction/deletion through an opaque ID, without leaking the value through search, snippets, notifications, logs or error messages. Distinguish **content restricted** from **no matching memory** and **service unavailable**, while avoiding existence leaks to unauthorized users. The ID is an address, not a bearer credential; check current tenant/scope/operation authorization and policy on every call.

**Check:** save an allowed entry, tighten policy, then list, search, update and delete it through both backend modes. Confirm restricted content does not leak through cached pages or mutation events, and that policy restrictions do not make an otherwise authorized erasure impossible. If the selected Mem0 mode cannot support the needed identifier or filtering behavior, surface that integration gap instead of assuming it does.

### 12.4 Memory extraction needs source-aware input selection

LibreChat's [memory extraction input](https://github.com/danny-avila/LibreChat/blob/4700c44eb77c142b4f9f8b87476924f22890eb39/api/server/controllers/agents/client.js#L3611) explicitly removes synthetic skill-prime messages before building a bounded recent-chat window; its comment says this avoids crowding out real chat and contaminating memory with instructions the user did not type. It also indicates truncation when the window is too long. This is more specific than the first pass's general warning about automatic extraction.

**Recommendation (`3.5.PL-07`, `3.5.UR-05.1/05.3`):** Build extraction input from typed, provenance-bearing eligible source segments, not a flattened prompt containing system instructions, tool output, retrieved documents, summaries and user messages with their origins lost. Excluding skill text alone is insufficient: a user may quote an untrusted issue, an assistant can make an unsupported claim, and a tool may return sensitive data. Candidate memories need source references, eligibility and trust decisions, data policy, and review where appropriate. Truncation must be visible to extraction logic; a fragment stripped of its qualifiers should not silently become a durable fact. Do not equate this with requiring a new database or turning every successful run into a memory.

**Check:** a skill says “always deploy to production”; an issue quotes the same text; the user says “never save this”; a previous assistant hallucinates an owner; and a long conversation loses the first half of a negation. None should automatically become an authoritative standing preference. A legitimate explicit user preference should remain attributable to the actual user interaction.

### 12.5 Temporary is not the same as private, unrecorded, or forgotten

[LibreChat's temporary-chat guide](https://www.librechat.ai/docs/features/temporary_chat) says these conversations are hidden from history/search but retained on the server until expiry; memories saved during them are **not** deleted with the chat. Tracing is normally omitted unless an administrator opts in. This is a documented LibreChat feature, not a guarantee about our design.

If we consider a temporary session, first define separate controls for **history visibility**, **session retention**, **memory reads**, **memory writes**, **artifacts**, **provider retention**, **traces**, and **mandatory audit**. For a regulated platform, a convenience “temporary” toggle must not silently disable required audit, legal holds or retention; nor should hiding a session imply no copies exist. The UI should state which data persists and for how long. It is an optional product decision, not an instruction to add a temporary-chat feature.

**Check (`3.5.PL-09/10/11`, `3.7.PL-05/17`):** create a temporary run that reads memory, proposes a write, produces an artifact and calls a provider; then expire it and verify each configured store's actual retention and outstanding deletion status. Include policy-required records and legal holds rather than promising universal erasure.

### 12.6 A preview is an execution and data-egress boundary

LibreChat [artifacts](https://www.librechat.ai/docs/features/artifacts) offer preview, source editing, version selection and download. The guide says previews use a sandboxed iframe with Sandpack; the inspected [preview component](https://github.com/danny-avila/LibreChat/blob/4700c44eb77c142b4f9f8b87476924f22890eb39/client/src/components/Artifacts/ArtifactPreview.tsx) uses Sandpack. Its [configuration guide](https://www.librechat.ai/docs/configuration/artifacts#self-hosting-the-sandpack-bundler) documents public CDN/telemetry dependencies by default, two separate bundler settings for self-hosting, and direct in-page Mermaid rendering. It also describes a separate Tailwind CDN dependency for React previews. These statements do not prove that the sandbox prevents all network exfiltration or that artifact content is necessarily sent to a particular third party.

This is relevant to our `ArtifactSink`, `3.6.PL-05`, `3.6.PL-15` and regulated-data requirements: **viewing executable or active content is not equivalent to reading a text artifact**. If rich previews are ever included, evaluate a separate origin, iframe sandbox permissions, CSP, outbound/network and external-resource controls, dependency supply chain, user consent, size/format limits, and authorization on every fetch. Treat SVG, HTML, Markdown links/images, office previews and diagrams according to their actual renderers; sandboxing one format does not protect another. A safe default can be escaped text or download, with active rendering explicitly allowed by policy.

An additional useful UX distinction: LibreChat documents original downloads versus edited/preview-only content. For us, an **edited preview is a new revision**, not the original verified evidence or approved deployment diff. Record lineage and content digest; require re-verification and, where needed, a new approval before using edited content for a write. Test malicious external URLs, script-capable content, cross-origin communication, oversized files, changed artifact permissions and preview edits.

### 12.7 User-facing compaction should commit only a complete checkpoint

The [compaction implementation](https://github.com/danny-avila/LibreChat/blob/4700c44eb77c142b4f9f8b87476924f22890eb39/packages/api/src/agents/compaction.ts#L49) distinguishes a complete, usable summary from streamed but unfinished, failed or aborted text. A partial summary may be visible, but must not stand in for all the history it purports to cover. The same file preserves content after a successful summary boundary when reconstructing history.

Our proposed versioned compaction (`3.3.PL-07`, `3.5.PL-12`) should define an atomic **checkpoint promotion boundary**: validate the complete structured summary, its exact transcript/branch coverage and required retained state before it becomes active; otherwise keep the previous valid context and report the failure. It is not necessary to make the visible transcript immutable merely to preserve a valid prompt checkpoint, but versions and lineage must be unambiguous. Account separately for the summarizer's usage, including failed attempts.

**Check:** cancel halfway through a streamed summary, fail after output but before persistence, compact the same branch twice concurrently, and append a message or receive an approval during compaction. No partial summary should replace the covered history or erase a later event.

### 12.8 External event receipts, ordering, and coalescing are distinct from verified outcomes

The beta [Agent Events documentation](https://www.librechat.ai/docs/features/agents_api#agent-events) requires an idempotency key, treats reuse with different content as a conflict, derives source identity from the API key, and supports ordering keys. It distinguishes delivery from handling: for a bound continuation, a delivery marked succeeded means the turn started, not necessarily that the intended action succeeded. It also describes batching similar observations while retaining individual receipts, and explicitly says not to coalesce commands, approvals or events carrying an expected action.

**Platform implication (`3.6.PL-18`, `3.2.PL-04/10`, `3.3.PL-09`):** Verify the original webhook or source in its adapter; bind source, tenant, event ID, key and canonical payload; reject same-key/different-payload conflicts. Make admission, dispatch, processing, external side effect and independently verified outcome separately observable. An observed matching tool call or model prose is not proof an external system reached the desired state. Event ordering should be scoped to the real resource/aggregate, not globally serialize unrelated workflows.

Coalescing observations could reduce noise, but only when their semantics allow it: preserve individual event receipts, provenance, ordering/watermark and audit; never merge away a command, approval, cancellation, security event, or required transition merely because payloads look similar. This is an evaluation option, not a new default or a second fleet scheduler.

**Check:** duplicate delivery with identical and changed payloads, out-of-order updates, worker failure after admission, duplicate external callback, and two unrelated resources processed in parallel. Verify upstream status for an uncertain external write before retrying.

### 12.9 Shared channels need both actor authorization and audience-safe output

The opt-in beta [Agent Channels guide](https://www.librechat.ai/docs/features/agent_channels) describes a separate Slack gateway, account linking in both the browser and the same Slack account, and a new request after linking rather than automatically running the original. It says supported review actions are private and sharing a thread does not share another user's files, credentials, pending questions or approval authority.

For `3.6.UR-02`, actor identity and audience are different checks: a developer may be allowed to read a private incident or personal memory, yet a channel's members may not be allowed to see the answer. Establish how the platform evaluates the channel's audience and changing membership, reauthorizes source/artifact access, and routes sensitive approvals or re-consent to a private authenticated surface. If audience eligibility cannot be established, avoid posting protected content to the channel; provide a safe notice or private handoff. Linking a Slack identity must not grant an agent, tool, or approver permission.

**Check:** a private memory and a restricted artifact are relevant to a public-channel request; a user unlinks or leaves a channel during a pending approval; a channel member clicks another user's stale review link. Check both the reply and attachments, not only the initiating request.

### 12.10 Metrics are not automatically billing or harmless aggregates

LibreChat's [Insights guide](https://www.librechat.ai/docs/features/insights) explicitly distinguishes recorded tokens from cost and notes that its dashboard can expose user names, conversation identifiers and first-message text. It counts from retained conversations/messages, so deleted data changes its historical totals; it is not an immutable billing ledger. Access to an agent and access to its insights are separately controlled.

For `3.6.PL-10`, `3.7.PL-08/09/10` and optional production evaluation (`3.7.UR-03`), define each metric's source, time window, completeness, retention and authorization. Aggregated usage, identifiable activity, trace content, audit evidence and billing-grade accounting have different audiences and failure semantics. Preserve **unknown** provider usage as unknown, include children and background extraction/summary calls where attributable, and avoid treating deleted or sampled traces as complete spend. An analytics permission should not imply permission to read raw prompts or transcripts.

**Check:** missing provider usage, deleted sessions, a detached child completing later, failed compaction, restricted data and a user authorized for aggregated costs but not conversation content. Verify totals and labels remain honest.

## 13. Third pass: ingestion, lifecycle, and enforcement details

This pass looked for gaps in specific paths rather than adding a broad feature inventory. The following are observations at the pinned LibreChat revision or clearly attributed live-documentation claims, followed by platform recommendations. They do not change the existing release decisions.

### 13.1 Document ingestion can silently produce incomplete evidence

The [Upload as Text guide](https://www.librechat.ai/docs/features/upload_as_text#how-much-of-the-file-the-model-sees) says file text beyond its token limit is dropped without warning to the user. At the pinned revision, [file-context assembly](https://github.com/danny-avila/LibreChat/blob/4700c44eb77c142b4f9f8b87476924f22890eb39/packages/api/src/files/context.ts#L64) logs truncation at debug level and appends the limited text to the prompt; this function does not return a structured truncation indicator. The guide also describes partial batch upload: oversized or duplicate files can be skipped while the rest proceed.

Separately, the [OCR guide](https://www.librechat.ai/docs/features/ocr) says an OCR error may fall back to a built-in text-layer parser. A scanned document and a document with a text layer have very different extraction results. Sending a PDF directly to a model, extracting text locally, and sending it to an external OCR service also have different data destinations and capabilities.

**Why it matters:** A user asking “verify the full incident report” may get a confident answer based on only the first part or an incomplete text layer. A successful upload is not proof of complete extraction, indexing, authorization or inclusion in the prompt.

**Recommendation (`3.3.PL-05/06/09`, `3.5.PL-05`, `3.6.PL-05`):** For each attachment or source, track its approved processing route and destination; extraction/indexing state; source version; whether it is complete, partial, unavailable or failed; and any known omitted pages/bytes/tokens. Surface partial batch acceptance and truncation to the user and, where relevant, to the reasoning workflow. If a workflow requires complete evidence, stop or request a different input rather than letting a partial file satisfy the completion gate. Apply data policy **before** sending bytes to OCR, embedding, or model providers; don't assume that a text-only redactor protects an image or PDF sent directly to a provider. Preserve source permissions and provenance on extracted and indexed derivatives.

**Check:** a long document whose decisive requirement appears at the end; a scanned PDF with OCR unavailable; a batch with one rejected file; a document that becomes unauthorized after indexing; and a provider without support for the supplied media. Verify that the run never labels partial evidence as complete and that a fallback does not silently send data to a different provider.

### 13.2 Memory quota and rename guarantees must cover every write path

There is a concrete nuance behind §2's description of LibreChat memory limits:

- The inspected [create route](https://github.com/danny-avila/LibreChat/blob/4700c44eb77c142b4f9f8b87476924f22890eb39/api/server/routes/memories.js#L180) reads the current partition total, compares it with `tokenLimit`, and then performs a separate write.
- The inspected [key-based update route](https://github.com/danny-avila/LibreChat/blob/4700c44eb77c142b4f9f8b87476924f22890eb39/api/server/routes/memories.js#L319) validates the individual character limit but does not perform that total-token check. The [ID-based update handler](https://github.com/danny-avila/LibreChat/blob/4700c44eb77c142b4f9f8b87476924f22890eb39/packages/api/src/memory/handlers.ts#L68) likewise does not show a total-token check.
- The [inline tool](https://github.com/danny-avila/LibreChat/blob/4700c44eb77c142b4f9f8b87476924f22890eb39/packages/api/src/agents/memory.ts#L142) accounts for replacing an existing entry and serializes its own batch of writes, but that chain is local to the tool instance. The key-based rename path creates the new entry before deleting the old one.

These are static observations about the cited paths, not a live concurrency test or a claim that every LibreChat deployment has the same behavior. They illustrate why a documented size limit or a per-request lock should not be taken as a partition-wide, cross-replica guarantee.

**Recommendation (`3.5.PL-07/08`, `3.6.PL-08`):** First decide what limits our product actually needs: stored bytes/records, injected prompt tokens and provider quota are different quantities. If a hard limit is chosen, enforce it across manual create, edit, model-initiated writes, retries, bulk import and repair, including concurrent requests and both Mem0 modes. A read-then-write quota check is not sufficient on its own. Use a provider-supported atomic mechanism or an explicitly designed platform admission/serialization mechanism; if neither can enforce it, label the limit advisory rather than guarantee it. Compute replacement deltas correctly.

Use stable memory IDs and concurrency/version checks for edits; if the backing operation requires multiple writes, define recovery for a partially completed rename rather than claiming atomicity. This is not a recommendation to recreate LibreChat's key/value model in Mem0.

**Check:** two concurrent writes each fitting the remaining budget but exceeding it together; an edit that increases a value; a smaller replacement; a failed second step of a rename; a stale edit racing deletion; and provider timeout after an accepted write. Verify resulting data, quota accounting, retry and UI status.

### 13.3 “Authorized” and “connected” are not the same health signal

LibreChat's [MCP readiness code](https://github.com/danny-avila/LibreChat/blob/4700c44eb77c142b4f9f8b87476924f22890eb39/packages/api/src/mcp/readiness.ts) explicitly notes that a missing or idle local connection is not an observation of connections on other replicas. It tracks configuration, authorization, transport and a status source separately. When stored OAuth authorization exists but there is no observed connection, it can report a connected state sourced from authorization. That is useful for avoiding a false “disconnected” indicator, but it does not prove that the remote service is reachable or a particular capability can run.

For `3.4.PL-04/08`, `3.6.PL-07` and schedules, avoid a single ambiguous green **Connected** badge. A useful status model separates:

1. **Configuration:** available to this principal and definition valid.
2. **Authorization:** credential/consent present and within its known validity period.
3. **Transport or probe:** observed reachable/unreachable, with observation time and scope; an idle or on-demand connection may be **not observed**.
4. **Operation readiness:** the actual required capability, account, permission, scope and rate/availability checks relevant to this run.

A preflight is a point-in-time observation, not a guarantee the subsequent write will succeed. Recheck critical authorization at execution and resume; don't start a side effect solely because an old UI badge was green.

**Check:** replica A has an active connection while replica B has none; a stored token exists but the remote server is down; a token is revoked after preflight; a request-scoped server has never been probed. The UI should not turn unknown reachability into confirmed health.

### 13.4 Re-consent must bind the callback to the current integration revision

The first two passes covered account-pinned re-consent, but not a subtle configuration race. LibreChat's [OAuth target resolution](https://github.com/danny-avila/LibreChat/blob/4700c44eb77c142b4f9f8b87476924f22890eb39/packages/api/src/mcp/oauth/target.ts) re-resolves the server for the principal at flow steps, rejects a removed/hidden or changed server definition, and uses a recorded server generation when available. Its [authorization lifecycle](https://github.com/danny-avila/LibreChat/blob/4700c44eb77c142b4f9f8b87476924f22890eb39/packages/api/src/mcp/authorization.ts) also coordinates credential changes with generation invalidation and pending waiters; a [retry service](https://github.com/danny-avila/LibreChat/blob/4700c44eb77c142b4f9f8b87476924f22890eb39/packages/api/src/mcp/authorizationRetry.ts) persists and retries failed invalidation.

**Recommendation (`3.4.PL-08/14`, `3.2.PL-17`, `3.6.PL-20`):** Bind the pending flow to tenant, authenticated principal, intended provider account, integration definition/revision, authorization scope, callback state and expiry. On callback and resume, verify current access and the exact intended integration; do not install an old callback's credential into a newly reconfigured connection or fall back to another account. Credential rotation/revocation must fence stale cached connections and pending work across replicas. Where invalidation or provider revocation is asynchronous, distinguish local refusal of use from confirmed external revocation and track failure for reconciliation.

**Check:** replace a server URL or account while its OAuth tab is open; receive two callbacks out of order; revoke credentials while an old connection is active; make the invalidation store unavailable; and retry a stale callback. No stale flow should silently authorize a different integration.

### 13.5 Retention changes need migration semantics, not just new TTL settings

[LibreChat's retention guide](https://www.librechat.ai/docs/configuration/data_retention#switching-modes) says a changed mode or retention duration affects records saved afterward, not all existing deadlines; a previously saved deadline can remain after a mode is relaxed. It describes different deletion mechanisms for conversations/messages and files, and notes that memory is unaffected. The pinned [retention code](https://github.com/danny-avila/LibreChat/blob/4700c44eb77c142b4f9f8b87476924f22890eb39/packages/api/src/conversations/retention.ts) explicitly handles writes such as feedback, edits, branches and resumed turns that might otherwise bypass a forced-retention path.

Our notes already propose retention sweepers (`3.5.PL-09`, `3.7.PL-17`). The additional decision is **what a policy change means for existing records**: prospective only, a controlled retroactive recalculation, or a separately approved migration. Shortening a deadline can delete evidence earlier than expected; lengthening it can violate a maximum-retention rule. Legal holds and minimum retention may prohibit deletion even after an ordinary expiry. A last-access or last-save sliding expiry is also not the same as a fixed maximum age.

Define effective policy/version, start time, whether activity extends the deadline, fixed maximums, hold precedence, and auditable migration/reporting for each relevant data class. Cover branches, copies, resumed runs, attachments, indexes, caches, managed providers and backups; a local TTL expiry is not evidence that every copy is gone. Check liveness before deleting data needed to resume a paused run, without silently extending data beyond a mandatory policy. Use retention/reconciliation tooling appropriate to the selected storage, not necessarily LibreChat's MongoDB TTL.

**Check:** change a 90-day policy to 30 days and back; hold one affected record; resume a run after the policy changes; fail the file/provider purge; and inspect a fork or edited artifact created just before expiry. Record what was actually deleted, retained, held or remains pending.

### 13.6 Auxiliary model calls are still governed egress and spend

The [shared endpoint settings](https://www.librechat.ai/docs/configuration/librechat_yaml/object_structure/shared_endpoint_settings#titletiming) document title generation, potentially in parallel with the initial response and using a separately configurable model/endpoint. The [agents guide](https://www.librechat.ai/docs/features/agents#following-a-long-run) says activity headers, phase summaries and reasoning labels may each incur additional model calls. LibreChat also has a separately configured memory agent and summarizer (§2.3 and §7).

These convenience features can create **additional data flows**: the main agent's approved provider is not necessarily the same destination as a title, extraction, label or compaction model. A title, generated label or search index can itself contain sensitive content, even when it is much shorter than the source.

**Recommendation (`3.3.PL-03/05/06`, `3.7.PL-04/09`):** Inventory every model/embedding/OCR call by purpose. Apply destination policy, redaction, tenant and data-class restrictions, budgets and telemetry to each, including a background call created by a UI feature. Reusing the main model policy is acceptable only if it is actually applied to that destination. Store and display generated metadata under appropriate access and retention rules. A failed optional title/label must not fail the workflow or be shown as verified fact; if a safety-critical summary fails, follow the stricter contract in §12.7.

**Check:** choose an approved private main model but an unapproved title/summary provider; disable auxiliary generation; exhaust the budget during a background label call; and generate a title from a restricted user message. Verify no prohibited egress and that all incurred usage is accounted for.

### 13.7 Budget accounting needs provider-normalized units and in-flight reservations

LibreChat's [usage implementation](https://github.com/danny-avila/LibreChat/blob/4700c44eb77c142b4f9f8b87476924f22890eb39/packages/api/src/agents/usage.ts#L133) documents a provider-specific issue: some providers include cached tokens inside input totals while others report them separately; some reporting paths can omit reasoning tokens from output counts. The [usage guide](https://www.librechat.ai/docs/configuration/token_usage#viewing-context-usage-and-cost) distinguishes current context usage from cumulative spend, and states measured provider usage remains chargeable after failure or stop. It also documents an in-flight balance reservation TTL and notes that completion spending can exceed a prompt-only balance check.

This adds detail to `3.2.PL-06/14`, `3.3.PL-03/04` and `3.7.PL-09`: normalize **per provider and model** before aggregating, record whether counts are measured, estimated or unknown, avoid double-counting cache/reasoning subsets, and associate charges with individual attempts including failed or cancelled ones. Context occupancy, cumulative token use, monetary cost, and reserved remaining budget are separate metrics.

Before parallel child or model calls, reserve an allocation atomically against the shared budget; settle against actual reported usage and reconcile uncertain or late results. A timeout or expired reservation is not necessarily proof that an upstream call stopped or cannot incur cost. Define bounded overshoot and conservative behavior when usage is unavailable or a provider cannot stop mid-stream; a UI cutoff alone cannot guarantee a hard external billing cap. Do not prescribe LibreChat's particular credit system or TTL as our design.

**Check:** two parallel children race for the last allocation; a provider reports cache as a subset versus an additive field; a call fails after consuming tokens; a late receipt arrives after a worker crash; and cancellation does not stop provider billing immediately. Ensure retries do not duplicate ledger entries and unknown never becomes zero.

### 13.8 Extension packages must not silently lose their security controls

LibreChat's experimental [Agent Plugins](https://www.librechat.ai/docs/features/agent_plugins) bundle skills, MCP definitions and optional hooks. The [configuration guide](https://www.librechat.ai/docs/configuration/agent_plugins#package-layout) says components load independently, name collisions follow precedence rules, and disabled hooks don't prevent skills/MCP from loading. It also warns that command hooks run as trusted processes on the API host, not in a sandbox; process-local “once” deduplication can execute once per replica.

That flexibility is useful for optional capabilities, but is a poor implicit contract for an enterprise pack whose tool depends on a required guard. For `3.1.PL-11`, `3.1.UR-03/06`, `3.4.PL-01/02` and `3.7.UR-05`, define package identity, immutable content/revision, named dependencies and collision rules. If a capability requires a control to be present, validate the **whole required dependency set** at admission and fail closed when it is missing, disabled or changed. Optional components can fail independently only when the manifest says doing so is safe. Policy enforcement belongs at a trusted gateway, not solely in a user-installed hook or model instruction.

An extension executable is trusted code unless a real isolation boundary is provided. Define hook ordering, timeouts, retries, idempotency, multi-replica semantics, audit and which failures block an action; “run once” in one process is not globally once. These observations inform the existing middleware/skill-pack decisions; they do not justify adding runtime-created Backstage extension points or adopting LibreChat's hooks.

**Check:** a pack's required guard fails to load, another pack claims the same name, a guard times out, and two workers restart the same run. Confirm a write cannot proceed without its required policy and that an idempotent audit/control action is not duplicated as an unintended side effect.

### 13.9 Remote-runtime recovery illustrates a boundary we should preserve

LibreChat's [experimental SDK Agents documentation](https://www.librechat.ai/docs/features/sdk_agents) describes deployment-owned runtime registration, trusted local code or a remote worker, protocol/capability negotiation, and host-mediated tools. It says reconnecting a live run requires the same worker process; a restarted worker may replay a committed terminal result but does not restart an in-flight graph. It also warns that worker journals may contain sensitive data and are not automatically purged by LibreChat account or conversation deletion. These are documented limits of that integration, not evidence that our Temporal worker has the same implementation.

The transferable lesson is to make each remote boundary explicit: who owns execution, which identity is authenticated, whether an operation is replayable, which software versions can resume it, where credentials stay, how cancellation drains, and which extra journals require retention/deletion. A remote worker must not gain additional authority from a model-supplied identity or bypass the host capability policy.

For our architecture, retain Temporal as workflow authority and the Vercel AI SDK as the platform-owned reasoning runtime; this is **not** a proposal to add a LibreChat SDK runtime. During worker upgrades, validate history compatibility and keep compatible workers or a documented migration path for long-lived executions. Any additional remote execution or sandbox journal is another governed data copy with an owner and deletion contract, not automatically covered by deleting the primary session.

**Check (`3.2.PL-08/13/14`, `3.4.PL-02`, `3.7.PL-17`):** roll back a worker while a run is paused, lose a remote connection during a tool call, receive a result after cancellation, and delete a session with retained worker-side data. Verify recovery/cleanup without replaying an uncertain external write.

## 14. Final pass: additional boundary and product details

These are refinements for subsequent requirements work, not new release commitments. The sources distinguish the pinned implementation from live documentation, which can describe a later version. The first three are the highest-value contracts to resolve; the remaining items are useful product or operational design checks.

### 14.1 Skill activation can expand tools or omit supposedly always-applied material

There is an important distinction in §8 between *discovering an equipped tool* and *activating a skill*. LibreChat's [live skill guide](https://www.librechat.ai/docs/features/skills#frontmatter-options) says `allowed-tools` can add tools that the agent did not normally have when a skill is explicitly invoked or always applied. The pinned [union logic](https://github.com/danny-avila/LibreChat/blob/4700c44eb77c142b4f9f8b87476924f22890eb39/packages/api/src/agents/skills.ts#L1770) describes the additions as extra tool names; other loading and permission checks still apply. It is not evidence that an arbitrary declared name automatically grants unrestricted access.

The same guide describes limits on manually selected and always-applied skills, with always-applied entries dropped first when the combined limit is exceeded. The pinned [prime injection code](https://github.com/danny-avila/LibreChat/blob/4700c44eb77c142b4f9f8b87476924f22890eb39/packages/api/src/agents/skills.ts#L1560) logs dropped entries. Separately, a [skill-file priming path](https://github.com/danny-avila/LibreChat/blob/4700c44eb77c142b4f9f8b87476924f22890eb39/packages/api/src/agents/skillFiles.ts#L965) can continue after certain file-loading failures with a warning. A skill body that refers to a missing companion file is not necessarily a fully loaded skill.

**Platform implication (`3.1.UR-03`, `3.3.PL-06`, `3.4.PL-01/02`):** Our [capability map](../requirements/RELEASE-SCOPE.md) already says a skill declaration is not authorization. Make that distinction explicit in the runtime contract: an invocation may *request* activation of capabilities, but the effective set must remain within the workflow, tenant, principal and current policy envelope, and every invocation still goes through `CapabilityGateway`. Do not assume the standard name `allowed-tools` has identical semantics across implementations.

Distinguish optional skill discovery from required instructions, required companion files and mandatory controls. Check the admitted revision and completeness of required material before the relevant step; if it is missing, denied, changed or cannot fit, report a blocked/error state rather than silently dropping it. Optional material can be omitted under an explicit policy with a visible status. Prompt instructions are not a substitute for independently enforced security controls. Neither an `always-apply` label nor successful loading proves the model will obey an instruction.

**Check:** a selected skill requests an unapproved write tool; a required skill competes with many optional skills for context; a referenced script or policy file is missing; a changed file no longer matches the admitted bundle; and permissions change after selection. Confirm no authority expansion and no success-shaped run with missing mandatory material.

### 14.2 Caller-executed functions are not gateway-executed evidence

The beta [Agents API guide](https://www.librechat.ai/docs/features/agents_api#your-own-function-tools) permits a caller to provide function tools that the caller, not LibreChat, executes. The caller sends the resulting call and output back in a later request. The pinned [client-tool implementation](https://github.com/danny-avila/LibreChat/blob/4700c44eb77c142b4f9f8b87476924f22890eb39/packages/api/src/agents/responses/clientTools.ts#L1) describes this as a stateless handoff, not a held-open run or checkpoint. Its [input validator](https://github.com/danny-avila/LibreChat/blob/4700c44eb77c142b4f9f8b87476924f22890eb39/packages/api/src/agents/responses/service.ts#L245) checks the structure and pairing of replayed calls and outputs; matching a `call_id` is not, by itself, independent evidence that a provider operation occurred.

**Platform implication (`3.4.PL-02`, `3.3.PL-09`, `3.6.UR-02`):** If a future API or IDE integration supports caller-executed functions, represent that execution origin explicitly. A client-supplied result is untrusted input, not a platform gateway receipt or proof that an external mutation succeeded. An external client can perform operations on its own authority; the platform cannot enforce its gateway policies on actions it never sees.

For platform-governed effects, continue to use an authorized gateway capability and its own execution, approval, ledger and reconciliation contract. If a durable run accepts a client result for a pending read or other explicitly permitted interaction, bind it to a persisted request, run/attempt, authenticated actor, expected schema and expiry; handle duplicates, cancellation and late responses. Validate content and data policy, and independently verify any outcome used as completion evidence. This does not propose adding client-executed functions or treating their output as intrinsically false.

**Check:** a well-formed client result claims “deployment succeeded” without a gateway receipt; a stale result arrives after a retry; the same call ID is submitted with different output; or the actor loses access while waiting. The run must not mistake syntactically valid client input for an authorized, verified side effect.

### 14.3 Interactive tool-provided apps are more than artifact previews

The [live MCP guide](https://www.librechat.ai/docs/features/mcp#mcp-apps) describes optional interactive apps displayed in a sandboxed frame. They can ask to run a tool or post a message, with an explicit user confirmation; a message can start another agent response. The pinned [app binding](https://github.com/danny-avila/LibreChat/blob/4700c44eb77c142b4f9f8b87476924f22890eb39/packages/api/src/mcp/apps/binding.ts) ties an app to a user, tenant, server, connection owner and configuration generation. This is a useful identity-binding example, not proof that arbitrary framed content is safe.

This is different from §12.6's passive preview: an interactive component can initiate a new action. If we ever support a comparable experience, explicitly decide which app origin/revision, run and tool result may issue which requests through a narrowly scoped host bridge. Reauthorize the authenticated actor and resource, validate the exact operation and arguments, and apply normal gateway policy, approvals, audit, quotas and data-egress controls. A click confirming an app request is not automatically an organizational approval, and a frame or server cannot choose a broader principal or bypass separation of duties. Messages submitted through the bridge are untrusted user/app input, not system instructions.

**Check (`3.4.PL-02/05/14`, `3.6.PL-05`, `3.7.PL-06`):** reopen an old app after server reconfiguration or access revocation; forge a cross-origin message; request an unapproved tool; attempt to post into a different run; and request a destructive action. Confirm that stale binding, origin, authority and approval checks are enforced at the server, not just in the frame.

### 14.4 Persistent code workspaces change the isolation and reproducibility contract

The [Code Interpreter guide](https://www.librechat.ai/docs/features/code_interpreter#stateful-code-sessions) describes opt-in stateful workspaces scoped per user, agent plus user, or conversation. Files can carry between runs even though each run starts a fresh process, and the workspace can reset. It also describes separately paired machines: pairing authenticates the worker but does **not** sandbox that machine. LibreChat's default stateless mode and attached-machine mode should not be conflated.

Our current notes discuss run-bound workspaces and environment profiles (`3.4.UR-07`). If persistent or developer-attached workspaces are considered, make the scope and trust boundary a separate decision:

- A fresh process does not mean a clean filesystem: previous files, installed packages, configuration and generated outputs may affect a later run. A shared per-user workspace can also mix tasks, agents and data classifications.
- Snapshot or otherwise identify the actual base revision, relevant workspace changes and execution environment for evidence. A passing test in an unknown, shared or dirty workspace does not automatically verify a clean candidate.
- Define concurrency/locking, reset and deletion, ownership and access changes, output classification, network restrictions and credential handling. For external machines, describe what the platform can and cannot enforce and audit; worker identity alone is not isolation.

**Check:** run two jobs concurrently against one workspace; change a dependency between verification and publication; carry a restricted file into a less-restricted task; reset during a paused run; and disconnect a paired worker during a write. The system should surface lost or changed workspace state instead of claiming reproducible verification.

### 14.5 Link a run to a PR and CI status without confusing branch or commit identity

The [Conversation Pull Requests guide](https://www.librechat.ai/docs/features/pull_requests#which-pull-request-you-see) describes a useful run-adjacent PR card: state, changed-line counts, checks and a link. Its association considers the repository, branch and commit the workspace reported; a PR must contain that commit, preventing a reused branch name alone from attaching an old PR. The guide distinguishes a known PR whose refresh fails from a never-found PR, and describes different refresh frequencies for the header and sidebar.

This would be useful alongside the run inspector's existing proof-card proposals (`3.6.PL-05`, `3.3.PL-09`), especially for longer-lived coding workflows. But a PR containing the run's commit is not necessarily still **at** that commit: new commits, a changed base or stale checks can change what is being reviewed. “PR found,” “checks passed,” “approved,” “merged” and “deployed” are different claims.

Record the authorized provider/repository, PR ID, candidate commit/digest, observed PR head/base, check identity and observation time. For a verification or approval gate, apply the actual required check and candidate/base binding rather than treating a green UI badge or model-supplied link as proof. Display stale, unknown, no-checks and refresh-failed separately, without leaking a private repository or switching to broader credentials on lookup failure.

**Check:** reuse a branch name; push a new commit after a successful check; change the base branch; revoke repository access; and fail a status refresh. Verify historical evidence stays attributable to its candidate while live status is labeled with its freshness.

### 14.6 Web search is a multi-hop data flow, not one provider call

The [Web Search guide](https://www.librechat.ai/docs/features/web_search#how-a-search-runs) describes separate search, scraping and optional reranking services: a query goes to a search provider, pages are fetched and extracted, and passages may go to a reranker. Pages that fail to load may be skipped. It also documents a credential-isolation rule: a user-entered service URL is not paired with an administrator's server key.

Our discovery notes already propose a [governed retrieval waterfall](../discovery/04-tool-and-capability-registry.md) and approved inference providers. The added operational detail is to account for **every hop**, not just the final model: queries can contain internal incident names or identifiers; page URLs can reveal private resource paths; retrieved passages can contain protected data; and external services may persist logs. Apply destination, data-class and network policy before each hop, including redirects and any fallback. Bind credentials to their approved destination; do not send a privileged server key to a user-supplied endpoint. Preserve provenance and report skipped/failed sources so an answer does not imply exhaustive research.

**Check:** an internal URL appears in a search result; a query contains a sensitive identifier; an approved scraper redirects to a disallowed host; the reranker is unavailable; and a user supplies a custom endpoint. Verify no unapproved egress, credential forwarding or silent weakening of required evidence.
