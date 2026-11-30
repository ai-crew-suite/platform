# Anything LLM

## Pass 1: Product and Architecture Review

### Executive summary

AnythingLLM is a local-first, workspace-centered application for chatting with documents and running agents. It also offers a desktop application, embedded chat, a developer API, visual agent flows, model routing, scheduled jobs and personal memory. It is a useful reference for making agent capabilities approachable, but its execution and trust boundaries are not interchangeable with our proposed Backstage control plane and Temporal runtime.

The strongest lessons for our platform are:

1. **Show the complete context used, not only the citations displayed.** AnythingLLM's inspected chat path can backfill prior sources into model context without including all of them in the current response's displayed sources.
2. **Keep visual flows and conversational tool discovery separate from execution authority.** A flow can be a model-callable skill, but a durable, governed workflow needs versioning, typed boundaries, identity, approvals and recovery beyond a sequence of in-process blocks.
3. **Scheduled and headless agents must not bypass approvals.** The inspected scheduled-job runner auto-approves requested tool approvals; our platform should apply the same risk policy whether a run starts from a UI, schedule or API.
4. **Forwarded identity is not authentication or delegation.** AnythingLLM's MCP guide explicitly makes that distinction; shared connections, caller-supplied user IDs and stale role data need particular care.
5. **Routing, tool selection and memory are useful optimizations, not policy.** Classifier calls, cached routes, reranker fallbacks and automatically promoted memories can change what leaves the platform or reaches a model.
6. **A desktop browser session changes the local-execution question.** Authenticated browsing can access information using a developer's existing standing even without exposing the password directly to the model. That is a separate, unresolved trust and consent decision.
7. **A public widget and developer API are distinct trust surfaces.** Origin restrictions, UUID session identifiers and service-wide API credentials are not substitutes for user authentication, resource authorization and bounded budgets.

These are recommendations and questions for requirements work, **not new launch decisions**. They do not replace the selected Temporal, Vercel AI SDK, Mem0, Backstage authorization or proposed `CapabilityGateway` architecture. Our [release-scope map](../requirements/RELEASE-SCOPE.md) contains proposals, conflicts and unresolved decisions, not proof of implementation.

### Review basis and limitations

- Reviewed the [feature index](https://docs.anythingllm.com/features/all-features), its listed feature pages, and selected linked guides for flows, MCP, scheduled jobs and model routing. The live documentation was checked on **2026-11-30 UTC** and may describe versions newer than the checkout.
- Inspected selected source paths in the local repository at commit [`b01447009150507ae0cfd1304e3492fcaf2a92d8`](https://github.com/Mintplex-Labs/anything-llm/tree/b01447009150507ae0cfd1304e3492fcaf2a92d8), dated 2026-11-24. Code links below are pinned to this revision. Source observations apply to the inspected path, not necessarily every client, deployment or release.
- This is a **first cross-product architectural pass**, not an exhaustive audit of every connector, API, roadmap item, desktop component or deployment configuration. No AnythingLLM deployment, benchmark, accessibility test or penetration test was performed.
- The pinned repository's [core license](https://github.com/Mintplex-Labs/anything-llm/blob/b01447009150507ae0cfd1304e3492fcaf2a92d8/LICENSE) is MIT; its [self-hosted terms](https://github.com/Mintplex-Labs/anything-llm/blob/b01447009150507ae0cfd1304e3492fcaf2a92d8/TERMS_SELF_HOSTED.md) describe separate operational and privacy claims. Check licenses, notices, branding and dependency terms separately before any reuse. This review adopts ideas, not source or assets.
- Related comparisons: [Open WebUI](ANALYSIS_OPEN_WEBUI.md), [LibreChat](ANALYSIS_LIBRECHAT.md) and [Workflow Builder](ANALYSIS_WORKFLOW_BUILDER_ANALYSIS.md).

### 1. Feature coverage and fit

| Documented area | AnythingLLM example | Relevance to our platform |
| --- | --- | --- |
| [AI agents](https://docs.anythingllm.com/features/ai-agents) / [chat modes](https://docs.anythingllm.com/features/chat-modes) | Workspace agent, general chat and document-focused query modes. | Useful interaction choices; query mode is not proof of complete evidence or a guarantee against hallucination. Sections 2–3. |
| [API access](https://docs.anythingllm.com/features/api) / [embedded widgets](https://docs.anythingllm.com/features/chat-widgets) | Developer API and Docker-only embeddable public chat. | Separate caller identity, delegated standing and public-surface decisions; section 9. |
| [Customization](https://docs.anythingllm.com/features/customization) | Personal theme/language and instance branding; availability differs between Desktop and Docker. | Reuse Backstage theming and localization first; instance defaults and personal choices are not security policy. |
| [Chat logs](https://docs.anythingllm.com/features/chat-logs) / [event logs](https://docs.anythingllm.com/features/event-logs) | Workspace/user chat exports, including training formats, and an operational event view. | Export and audit have separate authorization, retention and data-reuse purposes; section 10. |
| [Language models](https://docs.anythingllm.com/features/language-models), [embedding models](https://docs.anythingllm.com/features/embedding-models) and [vector databases](https://docs.anythingllm.com/features/vector-databases) | Independently configured local/cloud inference, embeddings and vector backends. | Compare actual contracts, egress and retrieval behavior, not provider counts; sections 2 and 6. |
| [Speech-to-text](https://docs.anythingllm.com/features/transcription-models) / [image generation](https://docs.anythingllm.com/features/image-generation) | Different providers for live voice and file transcription; image generation/editing in chat. | Illustrates separate input, provider, artifact and cost boundaries; optional product scope, section 10. |
| [Security and access](https://docs.anythingllm.com/features/security-and-access) / [privacy](https://docs.anythingllm.com/features/privacy-and-data-handling) | Single- and multi-user modes, workspace roles, telemetry controls and document removal. | Workspace access is not automatically enterprise tenant isolation; deletion includes derived copies; sections 7 and 9–10. |
| [Cloud deployment](https://docs.anythingllm.com/installation-docker/cloud-docker) | Self-hosted installation and PostgreSQL option. | Learn state ownership and upgrade/scale limits, not particular Docker or proxy recipes; section 11. |
| [Prompt variables](https://docs.anythingllm.com/features/system-prompt-variables) / [memories](https://docs.anythingllm.com/features/memories) | Dynamic prompt expansion and per-user global/workspace personalization. | Typed provenance and durable memory governance; sections 7 and 10. |
| [Model router](https://docs.anythingllm.com/model-router/overview) | Calculated and model-classified routing with sticky decisions. | Interesting UX, but candidate routing and classification egress must remain constrained by policy; section 6. |

The index is not the whole product: this pass also covers [agent flows](https://docs.anythingllm.com/agent-flows/overview), [custom skills](https://docs.anythingllm.com/agent/custom/introduction), [MCP](https://docs.anythingllm.com/mcp-compatibility/overview), [scheduled jobs](https://docs.anythingllm.com/scheduled-jobs/overview), [clarifying surveys](https://docs.anythingllm.com/features/agent-surveys) and the [desktop browser](https://docs.anythingllm.com/features/browser-tool). Their presence is not a recommendation to ship every surface.

### 2. Document retrieval, provenance and deletion

**What AnythingLLM does.** Its [chat-modes guide](https://docs.anythingllm.com/features/chat-modes) presents query mode as document-only and describes similarity thresholds. In the pinned [streaming chat path](https://github.com/Mintplex-Labs/anything-llm/blob/b01447009150507ae0cfd1304e3492fcaf2a92d8/server/utils/chats/stream.js#L160), pinned documents and parsed files can enter context, retrieval runs against the workspace namespace, and prior sources may be backfilled into `contextTexts`. The code separately returns current search sources; its comment says backfilled sources are not repeated in the displayed citations. The same path refuses query mode when it finds no context. These are observations of that path, not proof that every client has identical citation behavior.

**Our plan.** `3.5.PL-05/06` propose authorized Catalog/TechDocs retrieval and explicit pre-loop hydration. [Open WebUI's RAG review](ANALYSIS_OPEN_WEBUI.md#pass-2-knowledge--rag) already calls for source eligibility, extraction completeness, versioned evidence and staged indexing.

**Recommendation.**

- Record what was **available**, retrieved, backfilled, pinned, truncated and actually sent to each model call. Let an authorized user inspect a bounded, versioned context manifest even when the answer's inline citations are intentionally selective. Citations show attributed evidence, not proof that a claim is correct or the only evidence used.
- Define document-focused mode as a retrieval and response policy, not a promise that a model cannot use prior knowledge or fabricate an answer. Missing, stale, unauthorized, partial or failed sources need distinguishable outcomes. A high similarity score or a lowered threshold does not establish relevance, source completeness or access.
- The [privacy guide](https://docs.anythingllm.com/features/privacy-and-data-handling#deleting-documents-and-full-erasure) distinguishes removal from one workspace from deletion from the document library, including cached embeddings. Make equivalent distinctions for source records, indexed chunks, caches, histories, artifacts, backups and legal holds. Do not promise complete erasure from external providers or backup media without an actual deletion contract.
- The pinned [vector-cache helper](https://github.com/Mintplex-Labs/anything-llm/blob/b01447009150507ae0cfd1304e3492fcaf2a92d8/server/utils/files/index.js#L271) derives a cache filename from the document path; the inspected [LanceDB insertion path](https://github.com/Mintplex-Labs/anything-llm/blob/b01447009150507ae0cfd1304e3492fcaf2a92d8/server/utils/vectorDbProviders/lance/index.js#L317) can reuse cached chunks and vectors. This observation alone does not establish all invalidation behavior. For our caches, bind reuse to source version/digest, extraction, chunking, embedder version and policy, and enforce current access separately. Equal vector dimensions do not make embedding spaces compatible.

**Checks:** reuse a source from prior history, change only its ACL, fail an extraction page, switch embedding models without changing the source path, and remove one source shared by two workspaces. Verify the actual model context, viewer permissions and deletion state at every layer.

### 3. Visual agent flows versus durable workflows

**What AnythingLLM does.** The [flow guide](https://docs.anythingllm.com/agent-flows/overview) describes visual flows as agent-callable skills. Its [block guide](https://docs.anythingllm.com/agent-flows/blocks/intro) shows different block availability by deployment. In the pinned server [executor](https://github.com/Mintplex-Labs/anything-llm/blob/b01447009150507ae0cfd1304e3492fcaf2a92d8/server/utils/agentFlows/executor.js#L204), start, HTTP, LLM and web-scraping blocks run sequentially; a failed step stops the loop and direct output ends it early. The inspected [flow store](https://github.com/Mintplex-Labs/anything-llm/blob/b01447009150507ae0cfd1304e3492fcaf2a92d8/server/utils/agentFlows/index.js#L93) saves JSON files and rejects unsupported server block types. This does not describe all Desktop implementations.

Static flow variables are filtered from reported variables and exact matching values are masked in status text in this executor. The [HTTP block](https://github.com/Mintplex-Labs/anything-llm/blob/b01447009150507ae0cfd1304e3492fcaf2a92d8/server/utils/agentFlows/executors/api-call.js#L9) interpolates configuration and makes a request; exact-value masking alone cannot prove that transformed secrets, response bodies or every output destination are safe.

**Our plan.** `3.1.PL-01/04/05` propose typed workflow definitions and immutable revisions; `3.2.PL-01/03/12` propose Temporal execution, durable human waits and authoritative progression. Visual authoring is a separate product decision; [Workflow Builder analysis](ANALYSIS_WORKFLOW_BUILDER_ANALYSIS.md) already examines the editor/runtime boundary.

**Recommendation.** A future visual editor could compile a constrained, versioned representation to the **same** validated workflow and gateway contracts as code-authored definitions. Distinguish an agent choosing to invoke a flow from an operator starting a workflow; selection does not authorize its effects. Validate typed inputs and outputs, joins, capability requirements, secrets as references, policy, environment compatibility and revision identity before publication. Apply per-step authorization, idempotency and egress checks at execution, not just at design time. A sequential skill need not pretend to be a durable graph, and a diagram's end marker is not evidence that external effects succeeded.

**Checks:** a flow calls an HTTP write twice after a retry, contains an unsupported block, references a deleted credential, interpolates quotes into JSON, or is edited while an older run waits for approval. Verify no unapproved write, secret disclosure or mutation of the in-flight definition.

### 4. Scheduling, approval and recovery

**What AnythingLLM does.** The live [scheduled-jobs guide](https://docs.anythingllm.com/scheduled-jobs/overview) says jobs are available in single-user mode and provides tool selection, run history, generated files and continuation in a thread. Its [schedule guide](https://docs.anythingllm.com/scheduled-jobs/scheduling) says schedules use server-local time and a firing while the server is off is missed.

In the pinned source, [in-process timers and a queue](https://github.com/Mintplex-Labs/anything-llm/blob/b01447009150507ae0cfd1304e3492fcaf2a92d8/server/utils/BackgroundWorkers/index.js#L250) coordinate local job execution, with a database-backed in-flight check. [Startup recovery](https://github.com/Mintplex-Labs/anything-llm/blob/b01447009150507ae0cfd1304e3492fcaf2a92d8/server/models/scheduledJobRun.js#L302) marks queued/running orphan records failed; the [job runner](https://github.com/Mintplex-Labs/anything-llm/blob/b01447009150507ae0cfd1304e3492fcaf2a92d8/server/jobs/run-scheduled-job.js#L72) auto-approves requested tool approvals. Its `start` method logs database errors and returns the same `null` used for an already-in-flight job, so a caller cannot distinguish those outcomes from that return value alone.

**Our plan.** `3.1.PL-08`, `3.2.PL-03/10/18`, `3.4.PL-05/07` and `3.6.PL-06` propose Temporal schedules, durable approvals, idempotency and explicit overlap/catch-up behavior.

**Recommendation.** Keep the useful schedule builder, next-run explanation and run-history UX as candidates, while using Temporal for durable scheduling and execution. Define timezone/DST, occurrence identity, catch-up, overlap, pause, edit/version and quota policies. Approval is evaluated for the **specific action and current standing**, not automatically granted because a run was scheduled or a tool was allowlisted. Preauthorization, if allowed, must explicitly bind scope, effect, expiry and policy; otherwise suspend durably or fail visibly. Distinguish a skipped overlap from a database/dispatch failure, and reconcile uncertain external effects after timeout, cancellation or restart.

**Checks:** restart while a job is queued and while a write is in flight; schedule across a DST transition; revoke the owner's provider grant; trigger manually during an overlap; and require approval for an unattended destructive operation. Verify actual outcome, no silent auto-approval and no duplicate external write.

### 5. Agent skills, tool discovery and MCP identity

**What AnythingLLM does.** [Custom skills](https://docs.anythingllm.com/agent/custom/introduction) can execute Node.js and potentially other processes; its guide warns users to trust installed code. [Intelligent Tool Selection](https://docs.anythingllm.com/agent/intelligent-tool-selection) advertises reducing tool-schema overhead. At the pinned revision the [reranker](https://github.com/Mintplex-Labs/anything-llm/blob/b01447009150507ae0cfd1304e3492fcaf2a92d8/server/utils/agents/aibitat/utils/toolReranker.js#L125) scores tool descriptions against a truncated user prompt, keeps a configurable top set, and falls back to the original tool set if reranking fails. The [calling path](https://github.com/Mintplex-Labs/anything-llm/blob/b01447009150507ae0cfd1304e3492fcaf2a92d8/server/utils/agents/aibitat/index.js#L890) captures the user's prompt before adding parsed-file context. Advertising “unlimited” tools or a particular percentage saving is not a verified performance or recall guarantee.

The [MCP identity guide](https://docs.anythingllm.com/mcp-compatibility/forward-identity) says connections are shared and identity forwarding is opt-in. It explicitly says forwarding is **not authentication**; some entry points lack user or workspace identity, and developer API thread requests can specify a user ID. In the pinned [identity helper](https://github.com/Mintplex-Labs/anything-llm/blob/b01447009150507ae0cfd1304e3492fcaf2a92d8/server/utils/MCP/identity.js#L1), request-scoped context supplies HTTP headers and `_meta`, with user lookup cached per agent session.

**Our plan.** `3.4.PL-01/02/04` propose descriptors, the gateway and preflight; SD-09 leaves external MCP scope open. `3.4.UR-10` / SD-22 leaves advanced discovery open. SD-08 and BD-05 govern standing and identity across durable work.

**Recommendation.**

- Filter tools by trusted tenant, principal, workflow allowlist, current policy and provider eligibility **before** ranking; check again at invocation. Preserve required capabilities or fail preflight rather than allowing a ranker to omit a required tool. Evaluate task success, recall, latency, context size, egress and cost with realistic catalogs; fallback to all tools may exceed limits or disclose schemas.
- Treat plugin installation, in-process code, local stdio processes and remote MCP servers as different trust tiers. Verify signatures/provenance where supported, scope filesystem/network/credentials, and apply the SD-11 isolation decision; a manifest or “skill” label is not a sandbox.
- For any external MCP support, authenticate the calling workload and establish a verified, scoped delegation contract. Forward only necessary identity attributes; reject missing or untrusted standing when required, and recheck permissions at `tools/call` even if `tools/list` filtered results. A workspace slug, static shared key or caller-provided `userId` is not proof of tenant membership or authority. Cache identity and discovery only within an explicit freshness/revocation policy.

**Checks:** a necessary tool ranks below the cutoff, the ranker fails, two concurrent callers share an MCP connection, a role changes mid-run, and a machine caller supplies another user's ID. Verify tool eligibility, no cross-request identity mix-up and fail-closed privileged invocation.

### 6. Model routing and fallback are governed egress decisions

**What AnythingLLM does.** The [router setup](https://docs.anythingllm.com/model-router/setup) describes calculated rules, LLM-classified rules, a fallback model and sticky/cached decisions. It first describes rules as top-to-bottom, but its later evaluation flow says **calculated rules are evaluated before LLM rules**. The pinned [rule evaluators](https://github.com/Mintplex-Labs/anything-llm/blob/b01447009150507ae0cfd1304e3492fcaf2a92d8/server/utils/router/index.js#L446) separately filter and evaluate the two groups. Treat the live guide's more specific ordering as important to verify, rather than assuming a single global priority order. The classifier itself is another model call and destination.

**Our plan.** `3.1.PL-06`, `3.3.PL-01/02/05` and SD-14 propose logical model selection, provider restrictions and egress checks. This is not a commitment to a user-configurable router.

**Recommendation.** If dynamic routing is justified, use deterministic policy to first construct the allowed set for the current principal, task, data class, residency, model capabilities and budget. Only then may rules or a classifier choose among eligible models. Authorize the classifier's input and destination **before** classification, meter that call, and avoid sending the very data being classified to a provider that is not already permitted to receive it. A sticky route is a convenience hint, never a cached authorization decision: recheck on each call and on attachment, membership, provider or policy change.

Record route/rule/config revision, actual model, classifier and fallback reason without exposing prompt content in unrestricted logs. Define ordered-rule semantics, ambiguous matches, failure, capability mismatch and unavailable-provider behavior. Do not silently downgrade to a cheaper but unapproved provider.

**Checks:** a later prompt includes restricted data during a sticky window; an LLM rule and calculated rule both match; the classifier fails; a provider loses approval; and the selected model lacks vision or tool support. Verify no unauthorized egress or silent fallback.

### 7. Memory, personalization and source trust

**What AnythingLLM does.** Its [memory guide](https://docs.anythingllm.com/features/memories) describes per-user global and workspace memories, manual management and optional automatic Observer/Reflector extraction. It describes a separate auto-extraction toggle, scope promotion, limited injection and a recency fallback if ranking fails. The pinned [memory injection code](https://github.com/Mintplex-Labs/anything-llm/blob/b01447009150507ae0cfd1304e3492fcaf2a92d8/server/utils/memories/index.js#L23) appends selected memory text to the system prompt and logs errors; it can return an empty memory section when retrieval fails.

**Our plan.** Mem0 is the user-selected long-term memory solution; `3.5.PL-04` and `3.6.PL-08` describe governance and management proposals. Do not replace it with AnythingLLM's store or infer that Mem0 provides the same extraction, ranking or deletion semantics.

**Recommendation.** Consider separate user controls for using existing memories and proposing new ones, with readable scope, provenance, editing, deletion and explicit promotion across scopes. Scope should not be inferred solely by a model when user/repository/tenant ownership is ambiguous. Protect sensitive attributes and credentials from capture; treat memory as untrusted contextual data, not a system instruction or policy grant. Record which memory versions reached which provider, subject to privacy policy; make an unavailable or degraded memory service observable when relevant to the task. Selection fallbacks should not broaden scope.

**Checks:** a repository-specific preference is proposed as global, a memory includes adversarial instructions or a secret, a user revokes a source, and reranking or Mem0 is unavailable. Verify correct scope, visible degradation, current authorization and no unapproved provider egress.

### 8. Clarification and desktop authenticated browsing

**What AnythingLLM does.** [Clarifying Questions](https://docs.anythingllm.com/features/agent-surveys) provides batched typed questions, skip/dismiss and persisted answers, but the guide says it is UI/WebSocket-only and the agent decides when to invoke it. Its [desktop browser](https://docs.anythingllm.com/features/browser-tool) describes a separate persistent local browser session for authenticated, text-only scraping; it does not claim general interactive browser automation. Credentials remaining on the device does **not** mean retrieved content remains there: content returned to an agent can subsequently be sent to a model or another tool.

**Our plan.** `3.6.PL-04` and `3.2.PL-03/04` propose clarification and durable waits. Local developer-machine execution remains undecided, as do the applicable workload isolation details under SD-11.

**Recommendation.**

- Offer clarification as a typed, accessible run interaction with explicit required/optional fields, skip, cancel, expiry, authorization and durable resumption. Define a headless/API representation when that surface is supported. Clarification supplies information; it is not approval for an action.
- Treat authenticated local browsing as a **separate opt-in capability** from command execution, a hosted browser and ordinary URL fetching. Before deciding whether to support it, specify enrollment, selected domains/accounts, per-use consent, browser profile isolation, workspace/run scope, egress and data classification, revocation and cleanup. An existing logged-in browser can confer broad user standing; do not silently reuse the developer's default profile, cookies or credentials.
- Surface exactly what content is sent off-device, which provider receives it and whether the user can inspect or limit the result. Respect service terms and enterprise controls. Consider approved API/connector access first; local-only credential storage is not a substitute for provider or audience authorization.

**Checks:** a user dismisses a required question, a client disconnects during clarification, a logged-in page redirects to a different domain, and the same extracted page is routed to a cloud model. Verify explicit outcomes, authorization and data-flow visibility.

### 9. Programmatic access and embedded chat

**What AnythingLLM does.** The [API guide](https://docs.anythingllm.com/features/api) warns that anyone holding an API key can use the API. At the pinned revision, the [key model](https://github.com/Mintplex-Labs/anything-llm/blob/b01447009150507ae0cfd1304e3492fcaf2a92d8/server/models/apiKeys.js#L11) persists a generated secret and the [middleware](https://github.com/Mintplex-Labs/anything-llm/blob/b01447009150507ae0cfd1304e3492fcaf2a92d8/server/utils/middleware/validApiKey.js#L4) checks it against stored keys. The MCP guide explicitly cautions that API-key holders can supply a user ID in the applicable thread API.

The [widget guide](https://docs.anythingllm.com/features/chat-widgets) offers origin restrictions, chat limits and optional model/prompt overrides. The pinned [embed middleware](https://github.com/Mintplex-Labs/anything-llm/blob/b01447009150507ae0cfd1304e3492fcaf2a92d8/server/utils/middleware/embedMiddleware.js#L43) checks an `Origin` against configured hosts, accepts valid UUID session IDs, and counts chats for quotas; the [history route](https://github.com/Mintplex-Labs/anything-llm/blob/b01447009150507ae0cfd1304e3492fcaf2a92d8/server/endpoints/embed/index.js#L68) uses the embed and session ID after those checks. Origin is client-supplied outside a browser, a UUID is an identifier rather than verified user identity, and count-then-act quotas are not inherently atomic reservations.

**Our plan.** Backstage identity and resource-scoped authorization are the direction (`3.7.PL-06`); SD-04 leaves client channels open. An anonymous public widget is not implied by a Backstage run inspector.

**Recommendation.** Use host-supported authenticated service or user identity and resource/action authorization for API access; distinguish attribution from authority and do not let an integration impersonate a human by posting an arbitrary ID. If an anonymous widget is ever approved, give it an explicitly public corpus and narrowly scoped execution identity, independent session credentials, abuse controls, concurrent budget reservation and retention rules. Origin/CORS can constrain cooperating browsers but cannot authenticate arbitrary clients. Prevent user-controlled model, system-prompt or tool overrides from weakening mandatory policy; do not embed long-lived provider credentials in client code.

**Checks:** forge an Origin header outside a browser, guess or share a session ID, retry concurrent requests at a quota boundary, change the widget's workspace permissions and submit a prompt override. Verify current authorization, history isolation and bounded spend.

### 10. Prompt variables, modalities, exports and observability

- **Prompt variables:** AnythingLLM's [guide](https://docs.anythingllm.com/features/system-prompt-variables) says time variables use the host machine's time and invalid names remain unexpanded without a request error. For our `3.3.PL-06` prompt assembly, use typed variable definitions and explicit timezone, source, revision and missing-value behavior. Validate required variables before execution; never derive identity or authorization from model-visible substitution.
- **Audio and image:** The [transcription guide](https://docs.anythingllm.com/features/transcription-models) distinguishes live voice input from uploaded audio/video transcription and their separate providers. Its [image guide](https://docs.anythingllm.com/features/image-generation) describes generation, edits and model-dependent fallback. If adopted, authorize each data flow and artifact independently, disclose review/auto-submit behavior, meter billable calls, and preserve the original on edit. An unsupported edit must not be presented as a successful edit of the input. Voice scope remains SD-05.
- **Chat export versus audit:** [Chat exports](https://docs.anythingllm.com/features/chat-logs) include training-oriented formats; [event logs](https://docs.anythingllm.com/features/event-logs) list operational events. Neither a transcript nor a UI event log alone establishes an immutable audit trail, consent for training, or rights to redistribute source data. Apply separate export, evaluation and fine-tuning authorization; retain only what policy permits.
- **Privacy and telemetry:** The [privacy guide](https://docs.anythingllm.com/features/privacy-and-data-handling) and [self-hosted terms](https://github.com/Mintplex-Labs/anything-llm/blob/b01447009150507ae0cfd1304e3492fcaf2a92d8/TERMS_SELF_HOSTED.md) describe optional telemetry and local-first behavior. Treat those as upstream claims, not proof of air-gapped operation in every configuration. List actual external calls, model downloads, hosted services and update paths for each deployment; validate with network observation and document offline provisioning. Do not infer anonymization from a vendor label.

### 11. Deployment and coordination

The [cloud guide](https://docs.anythingllm.com/installation-docker/cloud-docker#scaling) cautions against horizontally scaling its SQLite backend and suggests a PostgreSQL image. A shared SQL database is helpful but does not by itself coordinate files, in-process timers, job ownership, model caches, live streams or external effects. The pinned scheduler explicitly uses in-process timers and marks in-flight jobs failed on startup; that is not evidence of multi-replica recovery or durable resumption. Its browser-scraping Docker example requests additional container privileges; do not copy those privileges into our deployment as a generic prerequisite.

For our topology, retain the [distributed-coordination analysis](ANALYSIS_OPEN_WEBUI.md#pass-10-deploy-anywhere---distributed-coordination): identify authorities and dependencies for Temporal, worker pools, SQL projections, artifacts, Mem0, streams and telemetry; test mixed-version rollout, worker failure, provider outages and coordinated restore. SD-02 and BD-02 remain open.

### 12. Prioritized decisions and acceptance scenarios

| Priority | Candidate requirement or decision | Existing direction |
| --- | --- | --- |
| High | Complete authorized context manifest and honest retrieval/deletion outcomes, including prior-source backfill. | `3.5.PL-05/06`, `3.6.PL-05`, BD-02. |
| High | Apply the same action-bound approval, standing and idempotency rules to interactive, scheduled and API runs. | `3.2.PL-03/10/18`, `3.4.PL-05/07/08`, SD-08/13. |
| High | Authorize classifier, actual model and every tool at their real data/dispatch boundaries; ranking and sticky caches never grant access. | `3.3.PL-02/05`, `3.4.PL-02/04`, SD-09/14/22. |
| High | Define identity provenance and revocation across shared MCP connections, headless work and Temporal. | CD-07, BD-05, SD-01/08/09. |
| Evaluate separately | Visual authoring, anonymous widgets, hosted media, authenticated local browsing and memory-extraction controls. | SD-04/05/11/22 and existing subsystem decisions; no implied launch commitment. |

**Integrated scenario:** a scheduled workflow uses an approved model and source, then requests an external write. While waiting for approval, the user's provider access is revoked and a source is removed; the worker restarts and the client reconnects. The platform should retain the approved workflow revision and durable waiting state, suppress revoked evidence, recheck current standing and action-specific approval, and report any already-dispatched external effect as reconciled or uncertain. A retry or schedule replay must not silently duplicate the write.

## Pass 2: Failure Boundaries, Evidence and Artifacts

### Purpose and additional evidence

This pass follows specific document refresh, attachment, streaming, generated-file, SQL-tool and usage paths that were not examined in depth in Pass 1. It supplements rather than repeats the first pass, and compares these observations with our existing proposals. Source links remain pinned to the same AnythingLLM commit; live documentation was checked on **2026-11-30 UTC**. The cited upstream tests were read, **not run**. This is not a full security audit or a claim that every AnythingLLM interface behaves identically.

**Most important refinements:**

1. A source can be updated while one or more indexes fail, so source freshness and per-consumer index freshness must be tracked separately.
2. An attachment accepted by an API can be omitted from model context; even successfully parsed attachments can be bypassed by an early query-mode refusal.
3. Artifact access, publication and garbage collection must use explicit durable references and fail safely if the reference inventory cannot be read.
4. A streaming transport closing, the user requesting cancellation and a durable run reaching a terminal state are different events.
5. Usage and cost need provenance and uncertainty; a stream chunk count, an estimated tokenizer count or a public price list is not necessarily a provider invoice.
6. Describing a SQL tool as read-only does not make the database connection read-only. Filesystem, SQL and document-generation capabilities each need distinct authority.

### 1. Document sync: source freshness is not index freshness

**What AnythingLLM documents.** Its [automatic document sync preview](https://docs.anythingllm.com/beta-preview/active-features/live-document-sync) watches individual eligible files, refreshes them across workspaces, warns about embedding costs and possible corruption, and says sync does not run while the process is stopped. Desktop local-file watching is a different path from the server's remote-source refresh. The guide's general claim that answers will stay accurate should not be read as a guarantee of successful indexing or correct model answers.

**What the pinned server path does.** The [sync worker](https://github.com/Mintplex-Labs/anything-llm/blob/b01447009150507ae0cfd1304e3492fcaf2a92d8/server/jobs/sync-watched-documents.js#L85) deletes a workspace document's existing vectors before adding new ones, then repeats the operation for other references selected by filename. When an add returns `vectorized: false`, the worker records a per-workspace failure but still writes the new source content and advances the next refresh. On a subsequent sync, identical source content is treated as unchanged, so that comparison alone does not retry the failed embedding. The upstream [unit test](https://github.com/Mintplex-Labs/anything-llm/blob/b01447009150507ae0cfd1304e3492fcaf2a92d8/server/__tests__/jobs/sync-watched-documents.test.js#L125) explicitly expects this behavior for an embedding failure. An exception can follow a different error path; these observations do not establish all vector-provider or Desktop behavior.

**Our plan.** `3.5.PL-05`, `3.6.PL-17` and the [Open WebUI ingestion analysis](ANALYSIS_OPEN_WEBUI.md#pass-2-knowledge--rag) already propose authorized retrieval and reindexing. A shared Catalog/TechDocs source and each index consuming it need independently observable progress; the fact that source ingestion advanced is not proof every downstream projection did.

**Recommendation.**

- Identify a source by trusted connector, tenant and stable source ID/version, not a filename alone. Record each destination's desired source revision, last successfully indexed revision, embedding/chunk configuration and authorization state.
- Stage a new index version, validate it, and publish it atomically at the destination when supported. If an adapter cannot support atomic replacement, explicitly define the degraded window, query behavior, rollback and repair; a database transaction cannot automatically make an external vector write atomic.
- Reconcile pending or failed destinations independently even if the source has not changed again. Expose partial failure, stale age, last successful check versus last successful indexing, retry exhaustion and operator repair. A “no change” fetch is not proof an earlier failed index caught up.
- Define what happens when the source is deleted, access is revoked, a connector returns empty content, the ACL changes without a content change, or the embedder is unavailable. Stale results must not bypass current authorization.

**Checks:** fail embedding after deletion of old vectors in just one of two destinations; retry with unchanged source text; restart between staging and promotion; change only the source ACL; and remove a shared source. Verify per-destination status and that repair does not require the author to edit the document again.

### 2. Attachment ingestion and prompt-budget truthfulness

**What the pinned API path does.** In [attachment processing](https://github.com/Mintplex-Labs/anything-llm/blob/b01447009150507ae0cfd1304e3492fcaf2a92d8/server/utils/chats/apiChatHandler.js#L46), if the collector is offline, document parsing is skipped and logged; per-file parse failures are also logged, and successfully parsed documents are returned alongside remaining image attachments. The synchronous handler then proceeds. In the [same handler](https://github.com/Mintplex-Labs/anything-llm/blob/b01447009150507ae0cfd1304e3492fcaf2a92d8/server/utils/chats/apiChatHandler.js#L269), query mode checks whether the workspace has vectorized documents **before** adding parsed attachments or pinned documents to the context; an empty vector namespace therefore causes an early refusal even if an attachment parsed successfully. The [upstream test](https://github.com/Mintplex-Labs/anything-llm/blob/b01447009150507ae0cfd1304e3492fcaf2a92d8/server/__tests__/utils/chats/apiChatHandler.test.js#L419) covers the query-refusal path.

Separately, the [pinned-document manager](https://github.com/Mintplex-Labs/anything-llm/blob/b01447009150507ae0cfd1304e3492fcaf2a92d8/server/utils/DocumentManager/index.js#L30) checks its accumulated token estimate before adding the next full document, rather than checking that document's projected total first. It skips documents lacking required metadata and catches other read/parse errors without reporting individual outcomes to its caller. Later model message compression is another step, so selection here alone does not establish what finally reaches the provider.

**Our plan.** The [LibreChat ingestion review](ANALYSIS_LIBRECHAT.md#131-document-ingestion-can-silently-produce-incomplete-evidence), `3.3.PL-06` and `3.5.PL-05/06` already distinguish processing, hydration and prompt assembly.

**Recommendation.** Return a structured outcome per attachment and pinned source: accepted, parsed, partial, unsupported, unavailable, rejected or excluded for budget/policy, with a safe reason and source revision. Distinguish a required input from optional enrichment: stop or ask the user before running if a required attachment cannot be used; do not imply the attachment was considered just because the upload was accepted. Evaluate all eligible context sources when deciding whether a document-grounded request has evidence; an empty vector index alone is not equivalent to no authorized attachment or pinned text.

Allocate budgets against the **projected** assembled message, reserving space for mandatory instructions, tools and output. Report actual inclusion/truncation after final provider-specific assembly, and reauthorize on use. A fallback tokenizer or source token estimate is useful for planning but cannot prove a hard provider limit.

**Checks:** collector offline; two files with one parse failure; a parsed attachment with an empty vector namespace; a pinned file larger than the remaining budget; and a file revoked between upload and dispatch. Verify the response and context manifest match what the model really received.

### 3. Generated artifacts: references, access and safe cleanup

**What AnythingLLM does.** Its [document-generation guide](https://docs.anythingllm.com/agent/usage/document-generation-agent) describes generating files in several formats. The pinned [file manager](https://github.com/Mintplex-Labs/anything-llm/blob/b01447009150507ae0cfd1304e3492fcaf2a92d8/server/utils/agents/aibitat/plugins/create-files/lib.js#L8) writes generated files under a storage directory and registers output metadata for chat history. The authenticated [UI download path](https://github.com/Mintplex-Labs/anything-llm/blob/b01447009150507ae0cfd1304e3492fcaf2a92d8/server/endpoints/agentFileServer.js#L135) searches accessible workspace chats for a matching output and, in single-user mode, completed scheduled runs. The developer [API download path](https://github.com/Mintplex-Labs/anything-llm/blob/b01447009150507ae0cfd1304e3492fcaf2a92d8/server/endpoints/api/document/index.js#L1219) instead uses API-key middleware and a validated storage filename. These are different access models; neither should be generalized to every output surface.

The [generated-file cleanup job](https://github.com/Mintplex-Labs/anything-llm/blob/b01447009150507ae0cfd1304e3492fcaf2a92d8/server/jobs/cleanup-generated-files.js#L8) uses a one-hour age grace period and inventories references in included chats and completed scheduled runs before deleting unreferenced files. The [chat lookup helper](https://github.com/Mintplex-Labs/anything-llm/blob/b01447009150507ae0cfd1304e3492fcaf2a92d8/server/models/workspaceChats.js#L206) logs a query failure and returns an empty list. **Inference:** an incomplete reference scan can be indistinguishable from an empty scan to this cleanup path; the age grace alone does not prove that long-running, failed or not-yet-published outputs are protected. This is a source-level risk, not a reproduced data-loss incident.

**Our plan.** `3.5.PL-01/03/11` propose `ArtifactSink`, bounded reads and sessions linking artifacts; `3.6.PL-19` and `3.7.PL-06` propose reauthorization. Artifact lifetime is not necessarily the same as transcript visibility or the lifetime of a temporary tool output.

**Recommendation.**

- Make each artifact a first-class record with tenant, owning run/attempt, producer, content digest, media type, state, audience and retention class. Publish bytes and durable references using an explicit staged/committed protocol with repair for partial failures; do not put large bytes in Temporal history.
- Reauthorize each download, preview and provider handoff against the artifact and its current parent policy. A storage path, output ID, workspace membership or session reference alone is not a universal entitlement. Differentiate UI user, scheduled owner and machine-client standing.
- Garbage collection must stop or quarantine candidates when the authoritative reference scan is incomplete, inconsistent or unavailable. Protect active attempts, pending publication, legal holds and retained records; support recovery and audit for deletions. Resetting context for a new conversation should not silently mean deleting evidence needed by an audit or another authorized run.
- Treat previewing active content as a separate security boundary; apply safe MIME handling, size limits and isolated rendering as appropriate. Show users whether the artifact is provisional, published, expired or unavailable.

**Checks:** a run generates a file and waits longer than the cleanup grace period before publishing; the reference store is unavailable during cleanup; the same artifact is linked by two sessions; one user's access is revoked; and a valid machine credential requests an unrelated run's output.

### 4. Stream completion, partial output and cancellation

**What the pinned chat path does.** It [saves the prompt before model generation](https://github.com/Mintplex-Labs/anything-llm/blob/b01447009150507ae0cfd1304e3492fcaf2a92d8/server/utils/chats/stream.js#L273), sends a prompt ID, and later persists nonempty generated text and sends a finalization event. The [default stream handler](https://github.com/Mintplex-Labs/anything-llm/blob/b01447009150507ae0cfd1304e3492fcaf2a92d8/server/utils/helpers/chat/responses.js#L35) resolves with accumulated partial text on an abort or streaming error; on a non-abort error it emits an `abort` chunk first. In the inspected calling path, nonempty returned text can subsequently be persisted and followed by a finalization event whose error field is false. A client therefore needs more than the last event to distinguish a complete answer from partial output.

The [abort helper](https://github.com/Mintplex-Labs/anything-llm/blob/b01447009150507ae0cfd1304e3492fcaf2a92d8/server/utils/helpers/abortSignals.js#L146) attempts to cancel the connector when the HTTP response closes, including a dropped connection or tab close. This is appropriate for some request-bound chats, but does not prove a remote provider or an already-started external action stopped.

**Our plan.** `3.2.PL-12`, `3.5.PL-02/11` and `3.6.PL-01/02` propose a durable run, versioned transcript and authenticated resumable SSE. Temporal progression and the UI stream have different responsibilities.

**Recommendation.** Persist a terminal outcome distinct from text: completed, failed with partial output, cancelled, timed out or outcome uncertain, with finish reason and output completeness. A stream transport close should not itself cancel a durable workflow; explicit authorized cancellation may request activity/provider cancellation and must report whether it was acknowledged. Reconnecting should recover an authorized snapshot and ordered event position or disclose a replay gap; SSE delivery is not the source of truth. Ensure retries and finalization do not overwrite a failure with a success-shaped event.

**Checks:** drop the network mid-token without cancelling; explicitly cancel during model generation; receive tokens then a provider error; reconnect after an event-retention gap; and cancel while a tool write may already have committed. Verify partial text, terminal status, spend and external outcome remain distinguishable.

### 5. Usage and pricing: estimates are not invoices

**What the pinned code does.** The [stream handler](https://github.com/Mintplex-Labs/anything-llm/blob/b01447009150507ae0cfd1304e3492fcaf2a92d8/server/utils/helpers/chat/responses.js#L76) uses provider usage when available, but otherwise increments its completion estimate once per text chunk. A chunk is not necessarily one token. The [performance monitor](https://github.com/Mintplex-Labs/anything-llm/blob/b01447009150507ae0cfd1304e3492fcaf2a92d8/server/utils/helpers/chat/LLMPerformanceMonitor.js#L85) estimates prompt tokens with a tokenizer and returns zero if counting fails. The [pricing helper](https://github.com/Mintplex-Labs/anything-llm/blob/b01447009150507ae0cfd1304e3492fcaf2a92d8/server/utils/helpers/modelPricing/index.js#L348) omits a price when its provider/model mapping is unknown, but treats listed local providers as zero API cost and coerces missing or invalid token counts to zero in its calculation. It fetches and caches public pricing data from `models.dev`. This is useful UI estimation, not necessarily contractual billing, total operating cost or an authoritative budget ledger.

**Our plan.** `3.3.PL-03`, `3.2.PL-14`, `3.7.PL-08/09` propose per-node usage, cost and budgets, explicitly preserving unknown usage as unknown.

**Recommendation.** Record each billable call with provider/model, usage source and quality (`reported`, `estimated`, `unknown`), units, attempt, price source/version/effective time and currency. Preserve unknown separately for input, output and cost. Distinguish provider API charges from infrastructure cost for a locally hosted model; zero API price is not proof of zero cost. Apply pricing tiers and cache/reasoning rates only when the corresponding units and contract are known, avoiding double counting. Reconcile estimates against later provider reports when possible without rewriting the original measurement.

For enforcement, use bounded reservations, explicit handling of unknown usage and a durable ledger across retries, classifier/embedding calls and partial failures. A display estimate is not by itself a safe spend limit.

**Checks:** a provider emits multiple tokens per chunk; final usage is missing after cancellation; price data is unavailable; a model has negotiated rates; and a retry is billed twice. Verify no unknown value is shown or enforced as a confident zero.

### 6. SQL and filesystem tools: authority below the prompt

**What AnythingLLM documents and implements.** Its [SQL agent guide](https://docs.anythingllm.com/agent/usage/sql-agent) explicitly recommends a read-only database user because instructing a model to issue only `SELECT` does not prevent mutations. The pinned [SQL tool](https://github.com/Mintplex-Labs/anything-llm/blob/b01447009150507ae0cfd1304e3492fcaf2a92d8/server/utils/agents/aibitat/plugins/sql-agent/query.js#L9) describes a read-only query and reasonable limit, but passes the supplied query to the connector. The inspected [PostgreSQL connector](https://github.com/Mintplex-Labs/anything-llm/blob/b01447009150507ae0cfd1304e3492fcaf2a92d8/server/utils/agents/aibitat/plugins/sql-agent/SQLConnectors/Postgresql.js#L25) executes it with the configured connection; the tool also reports the SQL in introspection text. This does not establish identical behavior for all SQL engines or configurations.

The [filesystem guide](https://docs.anythingllm.com/agent/usage/file-system-agent) says the skill is disabled by default, describes allowed folders and shows a read-only container mount option; Desktop grants configured folder and subfolder access for both reads and writes. The [save-files guide](https://docs.anythingllm.com/agent/usage/save-files) describes a local save dialog. These are different capabilities from generating a server-stored artifact and downloading it.

**Our plan.** `3.4.PL-01/02/05/07/08` propose capability contracts, gateway enforcement, approvals, reconciliation and credential standing. SD-11 leaves workload isolation and local execution decisions open.

**Recommendation.** If direct database querying is approved, use database-enforced least-privilege credentials, explicitly scoped schemas/rows and read-only transactions or replicas where applicable; deny unsafe operations at the database, not just in the prompt or a `SELECT` string check. Cap time, result size, concurrency and spend, and govern database identity, schema discovery, parameter handling and result egress. SQL, logs and errors may contain sensitive values: apply audience and redaction controls. Write-capable database actions, if allowed at all, need separate descriptors, approval and reconciliation.

For filesystem access, distinguish reading an approved source, writing to an isolated run workspace, publishing an artifact and modifying a user's existing local files. Resolve symlinks and other path aliases within the enforced sandbox; bind scope, read/write rights and lifetime to the actual executor, and disclose local versus remote location. A picker or mounted directory is not by itself a complete authorization or isolation model.

**Checks:** model requests a database mutation through a supposedly read-only capability; a query returns restricted rows; a model prints a sensitive SQL literal; a granted directory contains a symlink outside it; and a user downloads an artifact without granting write access to their working tree.

### 7. What to carry into requirements

| Candidate refinement | Existing owner or decision | Reason to retain |
| --- | --- | --- |
| Source revision and per-destination index revision/status, staged promotion and repair of partial refreshes. | `3.5.PL-05`, `3.6.PL-17`, BD-02. | Source fetch success is not index success. |
| Per-input processing outcomes and actual final prompt inclusion. | `3.3.PL-06`, `3.5.PL-05/06`, `3.6.PL-05`. | Accepted inputs and selected context may not reach the provider. |
| Durable artifact publication, independently authorized access and fail-safe reference-based cleanup. | `3.5.PL-01/03/11`, `3.6.PL-19`, `3.7.PL-06`. | Run/session state and stored bytes can change independently. |
| Explicit terminal outcome and event replay separate from transport connectivity. | `3.2.PL-12`, `3.5.PL-02`, `3.6.PL-01/02`. | A partially streamed response is not necessarily a successful run. |
| Metering provenance, unknown usage and reconciled budget reservations. | `3.3.PL-03`, `3.2.PL-14`, `3.7.PL-08/09`. | Estimates and public list prices are not actual billed usage. |
| Separate authorization and isolation for SQL, local files and artifact publication. | `3.4.PL-02/05/07/08`, SD-08/11/13. | Natural-language tool descriptions are not enforcement. |

These are refinements for the relevant subsystem and boundary decisions, not a request to add a general document-sync product, SQL agent, local filesystem agent or visual editor to launch scope.

## Pass 3: Final Cross-Boundary Review

### Purpose and conclusions

This final targeted pass checks additional product documentation and pinned implementation paths for audience changes, editable approvals, external channels, MCP discovery, vector adapters and desktop capture. It uses the same pinned revision and limitations as the earlier passes; live pages were checked on **2026-11-30 UTC**. The observations are source-level, not a deployment, penetration test or exhaustive connector review.

The additional lessons are: **make context promotion an explicit audience change; approve the exact final action and data; distinguish channel pairing from platform identity; treat MCP discovery and result semantics as versioned contracts; and do not rely on lossy vector namespace normalization for isolation.** Desktop screen capture and computer control are separate optional capabilities, not consequences of supporting chat or local execution.

### 1. Context promotion is an authorization change

The [document guide](https://docs.anythingllm.com/chatting-with-documents/introduction) distinguishes thread-scoped attachments from embedded workspace documents. Its context-window warning offers cancellation, continuing with pruning, or embedding for retrieval; it explicitly warns that embedding makes the document available to every thread in the workspace and, in multi-user mode, to users with workspace access. This is a useful example of showing the audience change **before** promotion. Full attachment text still means the available extracted text within the actual prompt budget, not proof of complete extraction or answer correctness.

**Our plan.** `3.5.PL-03/05/11`, `3.6.PL-19` and `3.7.PL-06` propose artifacts, retrieval, sessions and resource authorization. They do not automatically establish a shared document library or grant every session participant access to every uploaded file.

**Recommendation.** If the platform offers “use this document in more contexts,” treat that as a deliberate promotion with a destination, proposed audience, source and derivative permissions, retention, version and embedding-provider disclosure. Check the actor may share the source with **that** audience, not merely read it; require a policy-compatible grant or reject the operation. Do not silently respond to a context overflow by broadening access or substituting retrieval for full-text analysis. Preserve the original and make partial indexing, ongoing permission changes and revocation visible. This applies equally to promoting an attachment to a knowledge source, to a generated artifact, or to a proposed memory, though each has its own lifecycle.

**Checks:** attach a private incident file to a run shared with a colleague, then try to promote it to a team source; change the workspace audience during indexing; and revoke the original source while an embedding remains. Verify no unauthorized viewer, model call or search result gains access.

### 2. Editable approvals must bind the final action and its data

The [Gmail guide](https://docs.anythingllm.com/agent/usage/gmail-agent) documents a single-user skill with approval for mutating actions and attachment use. The pinned [WebSocket approval path](https://github.com/Mintplex-Labs/anything-llm/blob/b01447009150507ae0cfd1304e3492fcaf2a92d8/server/utils/agents/aibitat/plugins/websocket.js#L248) supports a whitelist and an environment-based auto-approval, a timeout and an optional edited payload. In the inspected [send-email tool](https://github.com/Mintplex-Labs/anything-llm/blob/b01447009150507ae0cfd1304e3492fcaf2a92d8/server/utils/agents/aibitat/plugins/gmail/send/gmail-send-email.js#L113), attachment bytes are prepared before the per-file approval; the final email approval can then edit recipients, subject and body. The [edit helper](https://github.com/Mintplex-Labs/anything-llm/blob/b01447009150507ae0cfd1304e3492fcaf2a92d8/server/utils/helpers/agents.js#L32) limits editable fields and drops the original HTML body if the plain-text body is edited.

These are useful UX ideas, but they show why approval is not just a Boolean on a tool name: a previously approved attachment can subsequently have a different recipient, and preparing bytes can itself read sensitive local data before the approval prompt. This is a design observation about the cited path, not a claim that the final send is always unauthorized or that all clients use the same flow.

**Our plan.** `3.4.PL-05/06/07/08`, `3.6.PL-03` and `3.7.PL-05/07` propose previews, action staging, reconciliation, standing, authorized approval and audit; SD-13 leaves policy authority open.

**Recommendation.**

- Bind an approval to an immutable or content-addressed **final action envelope**: capability and revision, actor/standing, target, recipients, effect, arguments, attachment identities/digests, relevant policy version and expiry. Present the material details the approver can actually authorize.
- Treat user edits as a new candidate action: validate and re-evaluate authorization, egress, data classification and risk for the **edited** recipients and payload before commit. If an edit changes the applicable approval or separation-of-duties requirements, obtain the appropriate approval again. Keep the approved and executed envelopes correlated in audit without logging sensitive payloads unnecessarily.
- Authorize reading an attachment separately from sending it; an approval to transmit a file is not necessarily permission to inspect arbitrary paths first. If previewing requires reading, explicitly authorize and constrain that preview. Preapproval must be policy-bound and narrowly scoped, not a blanket grant by skill name.

**Checks:** approve a file for an internal recipient, edit the final recipient to an external address, revoke the provider grant while the card is open, modify the source file after preview, and submit duplicate responses. Verify the approved data and actual destination still match, or that a new approval is required.

### 3. External channels need identity and delivery contracts

The [Telegram guide](https://docs.anythingllm.com/channels/telegram) describes pairing, chat, citations, files and agent actions, but limits the bot to single-user mode. It is not a multi-user enterprise identity integration. In the pinned [startup path](https://github.com/Mintplex-Labs/anything-llm/blob/b01447009150507ae0cfd1304e3492fcaf2a92d8/server/utils/telegramBot/index.js#L110), the bot fetches a batch of pending updates, retains only the last message per chat, advances the update offset and then processes retained messages. This is an intentional backlog policy, not durable delivery of every command. Pending approvals are held in a process-local map; the [callback dispatcher](https://github.com/Mintplex-Labs/anything-llm/blob/b01447009150507ae0cfd1304e3492fcaf2a92d8/server/utils/telegramBot/utils/navigation/index.js#L10) checks that the chat is verified, and the [approval callback](https://github.com/Mintplex-Labs/anything-llm/blob/b01447009150507ae0cfd1304e3492fcaf2a92d8/server/utils/telegramBot/utils/navigation/callbacks/handleToolApproval.js#L30) looks up a pending request by ID. This is not a complete assessment of Telegram or AnythingLLM authorization.

**Our plan.** `3.6.UR-02` / SD-04 leaves non-Backstage interaction channels unresolved; `3.6.PL-02/03` and BD-05 already address run access, approvals and identity propagation.

**Recommendation.** If a channel is approved, bind each external account and channel installation to a verified platform principal and tenant, with explicit account-linking and revocation. A paired chat, group membership, message ID or bot token is not by itself the platform principal's authority. Authenticate each inbound event, deduplicate by provider event ID, define replay/ordering and outage behavior, and surface missed or expired actions instead of silently claiming delivery. A channel message may be visible to additional participants or retained externally: authorize content and artifact egress to that audience.

Approval callbacks must resolve a durable, single-use task against its run, recipient, actual authenticated actor, action revision and current authorization, regardless of which channel delivers the notification. A notification or button is not approval authority. Support secure handoff to Backstage when the channel cannot present or authenticate the required details.

**Checks:** reconnect after multiple queued commands, receive a duplicate callback, revoke a linked account while an approval is pending, forward a notification into a group, and restart the bot while a run waits. Verify ordering/deduplication, current standing, audience and durable approval state.

### 4. MCP discovery, schema changes and typed outcomes

The live [MCP Docker guide](https://docs.anythingllm.com/mcp-compatibility/docker) says AnythingLLM supports MCP **tools**, not Resources, Prompts or Sampling, and describes starting/reloading servers and on-demand dependency installation. Protocol support should therefore be evaluated by capability and version, not inferred from a broad “MCP compatible” label.

The pinned [MCP adapter](https://github.com/Mintplex-Labs/anything-llm/blob/b01447009150507ae0cfd1304e3492fcaf2a92d8/server/utils/MCP/index.js#L26) follows paginated tool listings and detects repeated cursors, then maps remote descriptions and input schemas into agent tools. A failed listing is logged and returns `null`. At invocation, the adapter uses the currently registered client for the server name; it logs arguments and results, turns caught call failures into strings and [serializes `isError` results](https://github.com/Mintplex-Labs/anything-llm/blob/b01447009150507ae0cfd1304e3492fcaf2a92d8/server/utils/MCP/index.js#L357) for the model. The [reload path](https://github.com/Mintplex-Labs/anything-llm/blob/b01447009150507ae0cfd1304e3492fcaf2a92d8/server/utils/MCP/hypervisor/index.js#L267) replaces clients after an in-flight boot scan. These observations do not prove how every in-flight call behaves across every reload.

**Our plan.** `3.4.PL-01/02/04`, BD-01 and SD-09 already distinguish capability descriptors, preflight, tool-level errors, retries and the still-open external-MCP decision.

**Recommendation.** If consuming MCP is approved, maintain a verified server identity plus a versioned discovery snapshot with namespaced tool IDs, schema digests, declared effects, trust and policy. Bound pages, schemas, payloads and time; show incomplete discovery as degraded, not “no tools.” Remote descriptions, schemas, tool results and error strings are untrusted data, not policy instructions. Revalidate or fail/re-stage a proposed action if the resolved server/tool contract changes between discovery, approval and dispatch; define how reload affects in-flight calls.

Preserve a machine-readable distinction between transport failure, timeout, cancellation, protocol `isError`, invalid result and successful output even if a model also receives an explanation. Retry a read only under its policy; for a potentially committed write, reconcile first. Redact and authorize tool arguments/results before logging or displaying them.

**Checks:** a server changes a tool schema under the same name; pagination loops or a later page fails; a server restarts during a call; and a write times out after the remote system commits. Verify contract freshness, typed status and no blind duplicate effect.

### 5. Vector-adapter isolation and retrieval semantics

The pinned [Milvus adapter](https://github.com/Mintplex-Labs/anything-llm/blob/b01447009150507ae0cfd1304e3492fcaf2a92d8/server/utils/vectorDbProviders/milvus/index.js#L23) replaces unsupported collection-name characters with underscores. This transformation is not one-to-one: for example, the inputs `team-one` and `team_one` both normalize to `anythingllm_team_one`. The inspected [query path](https://github.com/Mintplex-Labs/anything-llm/blob/b01447009150507ae0cfd1304e3492fcaf2a92d8/server/utils/vectorDbProviders/milvus/index.js#L355) uses the normalized collection name. This demonstrates an adapter-level collision **if distinct upstream identifiers with those forms reach it**; the review did not establish that both can be created through every workspace entry point or reproduce cross-workspace access.

Retrieval semantics also vary. The pinned [Lance reranking path](https://github.com/Mintplex-Labs/anything-llm/blob/b01447009150507ae0cfd1304e3492fcaf2a92d8/server/utils/vectorDbProviders/lance/index.js#L99) obtains a bounded candidate set, filters by vector threshold before reranking and logs reranker errors; on that caught error it returns an empty result. The enclosing [search path](https://github.com/Mintplex-Labs/anything-llm/blob/b01447009150507ae0cfd1304e3492fcaf2a92d8/server/utils/vectorDbProviders/lance/index.js#L428) reports `message: false` for the resulting response. By contrast, the inspected [Qdrant path](https://github.com/Mintplex-Labs/anything-llm/blob/b01447009150507ae0cfd1304e3492fcaf2a92d8/server/utils/vectorDbProviders/qdrant/index.js#L61) applies its threshold directly to the returned score. Neither a score nor a setting is automatically comparable across adapters, models or ranking stages.

**Our plan.** `3.5.PL-05` proposes authorized hybrid search; BD-02 leaves vector placement open. We have not established that a platform-owned vector database is necessary.

**Recommendation.** Where an adapter maps tenant/source identifiers to backend names, use stable collision-resistant identifiers within the backend's length/character limits, enforce uniqueness and verify migration/delete operations cannot target another owner. Isolation must also be enforced on actual retrieval and hydration, not just implied by a name. Define adapter contracts for score metric/direction, filtering order, candidate limits, empty results and failures; an unavailable reranker must not masquerade as an authoritative “no evidence” result. Evaluate recall, ACL isolation, latency and budget on representative data before copying thresholds or claiming a ranking improvement.

**Checks:** provision identifiers that normalize alike, attempt cross-tenant retrieval and deletion, fail the reranker with eligible results present, and migrate a corpus to another backend. Verify isolation, explicit degradation and independently calibrated retrieval behavior.

### 6. Desktop capture and computer control are separate products

The [Desktop Assistant guide](https://docs.anythingllm.com/desktop-assistant/features) describes selecting an application, display or screen area and sending a screenshot as context; its page says those screen-capture features are unavailable on Linux. The [assistant introduction](https://docs.anythingllm.com/desktop-assistant/introduction) states that non-local providers receive text and image content, with an on-device OCR fallback for certain non-vision configurations. A screenshot is not the application's raw files, but it can include sensitive information from unrelated applications or notifications.

The [computer-use preview](https://docs.anythingllm.com/beta-preview/active-features/computer-use) separately describes experimental mouse/keyboard control, a fixed external model in that documented preview, screen-recording/accessibility permissions on macOS, supervision and an emergency stop. The guide says actions are not currently stored in workspace chat history. These are live-documentation claims, not a source verification of current Desktop behavior.

**Recommendation.** Decide screen capture, authenticated browsing, local filesystem access and computer control independently; none follows automatically from SD-04 or SD-11. If capture is supported, require explicit selection and preview, establish data classification and provider eligibility for the actual pixels/OCR text, and show where they are sent and retained. If computer control is ever supported, define a dedicated isolated environment and scoped standing where feasible, visible active state and emergency stop, action/time budgets, approval for sensitive effects, and appropriately protected action records. A pause is not guaranteed rollback of an action already committed. Do not imply that supervision alone eliminates prompt injection or accidental disclosure.

**Checks:** a selected screen includes a credential notification; a cloud model is not approved for captured pixels; the user stops immediately after a UI submission; and an agent encounters instructions embedded in a page. Verify egress, action authority, durable outcome and safe handling of untrusted content.

### 7. Completeness and remaining boundaries

Across the three passes, this review covers the supplied feature index plus representative flows, scheduled work, retrieval, memory, attachments, artifacts, API/widget access, MCP, channels and desktop capabilities. The strongest recurring work is already mapped to subsystem and boundary proposals; the next productive step is to resolve those decisions and incorporate selected acceptance criteria, **not** to adopt AnythingLLM wholesale.

This is sufficient for a targeted architectural reference review, not a guarantee of exhaustive coverage. Individual connectors, every vector backend, every client/API path, enterprise identity behavior, current Desktop implementation, third-party packages, performance, accessibility and security remain unverified. Any adoption decision would need its own current-version assessment and practical tests.
