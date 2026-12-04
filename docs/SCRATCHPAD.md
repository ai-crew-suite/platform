SD-22 **UX accelerators.** Speculative follow-ups, mention autocomplete, context collector, `/troubleshoot` meta-agent, intent routing, alert aggregation / quiet hours. Semantic virtual tool clustering is no longer part of this decision: it is permanently excluded by §9 `OOS-04` through [ADR-002](../adr/ADR-002-vector-storage-and-rag-architecture.md) and [RFC-500](../rfc/RFC-500-vector-stores-and-large-output-inspection.md). Affects capability map items 03, 04, 06. Blocking: No

## Out of scope

OOS-04 Semantic or embedding-based tool clustering and vector pre-filtering of tool registries: capability-descriptor embeddings, semantic cluster formation, virtual tool-group expansion, and pre-activating tool subsets through vector similarity.04 §Embedding-Guided Virtual Tool Clustering (`CapabilityDescriptor` Scaling); 04 §Pack-Scoped Virtual Tool Cluster Registration; `3.4.UR-10`; SD-22 (tool-clustering dimension only); [ADR-002](../adr/ADR-002-vector-storage-and-rag-architecture.md); [RFC-500](../rfc/RFC-500-vector-stores-and-large-output-inspection.md) Permanently excluded, not deferred. Tool selection remains governed by deterministic capability requirements, `PermissionsService`/policy, allow-lists, registry negotiation, and the native capability registry. This exclusion does not affect document RAG, author-defined `@vectorstores` operations, or large-output inspection.

## 3.2.UR-05 Cross-team sibling workflow collision detection, alert aggregator / quiet-hours workflows, and monthly knowledge-promotion consolidation (SD-17, SD-22).

## 3.3.UR-05 Read-only diagnostic meta-agent `/ troubleshoot` (SD-22).

This proposes a separate read-only helper that diagnoses why a workflow run failed. An operator could select "Diagnose Workflow" or invoke /troubleshoot with a run ID; the helper would inspect authorized, redacted run records and suggest possible causes and next steps.

It cannot change the workflow or infrastructure itself. Its diagnosis is an explanation, not guaranteed proof of the root cause.

**Unresolved:** Whether this convenience feature ships at launch under SD-22. See the [diagnostic proposal](docs/discovery/06-backstage-control-plane.md#L1027).

## 3.3.UR-06.1 Speculative follow-ups (SD-22).

> Suggest possible next questions or actions after a response-for example, "Inspect the deployment logs." They're suggestions, not actions taken automatically.
>
> **Unresolved:** Whether this UX accelerators ships at launch. Suggestions must not bypass authorization or approval. See [follow-up suggestions](docs/discovery/03-agent-reasoning-runtime.md#L948).

## 3.3.UR-06.2 `#`/`@` mention expansion (SD-22).

> Resolve references such as `@component:default/checkout-service` or `#run:123` into relevant context before asking the model, subject to access checks.
>
> **Unresolved:** Whether this UX accelerator ships at launch. See [reference expansion](docs/discovery/03-agent-reasoning-runtime.md#L936).

## 3.3.UR-06.3 Pre-loop intent routing (SD-22).

> Choose an appropriate handler before starting a full agent loop - for example, route a simple ownership question to a read-only catalog lookup.
>
> **Avoiding a full agent loop and avoiding an LLM call are separate choices.**
>
> A full agent loop might ask a model what to do, execute a requested tool, return the result to the model, and repeat until the task is complete. Pre-loop routing instead selects a handler up front. That handler might be deterministic, or it might use a model in a more limited way.
>
> For *“Who owns `checkout-service`?”*, possible paths include:
>
> | Path                     | How it works                                                 | LLM calls   |
> | ------------------------ | ------------------------------------------------------------ | ----------- |
> | **Deterministic lookup** | An explicit command or reference selects the catalog handler, which retrieves and displays the authorized owner field. | None        |
> | **Single-turn response** | The handler retrieves the owner, then asks a model to phrase an answer. | One         |
> | **Full agent loop**      | The model chooses a tool, receives the result, and decides whether it needs more information. | One or more |
>
> The **router itself** might use explicit commands or rules, or it might call a lightweight classifier. So even the first path could involve an LLM if the router uses one; it’s not inherently LLM-free.
>
> The proposed [`intent router`](docs/discovery/03-agent-reasoning-runtime.md#L748) sketches both explicit routing and model-based classification. Its purpose is to avoid unnecessary multi-step reasoning, not necessarily every model call or Temporal execution.
>
> The trade-off is that routing can misclassify a request or add overhead. An ambiguous request should have a safe route to the general workflow or clarification, and every fast path still needs the applicable authorization and data controls. Whether to ship this remains open.
>
> There are several ways to implement it, ranging from a small explicit dispatcher to a fairly sophisticated classification system.
>
> **Basic flow**
>
> ```text
> User request
> ↓
> Identify an eligible handler
> ↓
> Check permissions and resolve required context
> ↓
> Run the handler
> ↓
> Return an answer, ask for clarification, or use the general agent
> ```
>
> For example:
>
> ```text
> “Who owns @component:default/checkout-service?”
> 
> 1. Recognize an ownership request and the explicit component reference.
> 2. Select the catalog-ownership handler.
> 3. Check that the user can read that component.
> 4. Fetch its owner from the catalog.
> 5. Return the owner, or report that it is unavailable.
> ```
>
> No model call is needed **if the request can be reliably recognized and the answer rendered deterministically**. The catalog query still goes through the normal permission and capability controls.
>
> **Three implementation levels**
>
> **1. Explicit routing: relatively simple**
>
> The user or calling UI selects a handler directly—for example, a catalog page’s **“Show owner”** action or an explicit command.
>
> ```typescript
> // Illustrative, not a proposed finalized API
> if (request.command === 'catalog-owner') {
>   return catalogOwnerHandler(request);
> }
> 
> return generalAgentHandler(request);
> ```
>
> This needs a handler registry or dispatcher, input validation, authorization, error handling, and tests. It avoids ambiguity, but only works when the user or UI provides a recognizable signal.
>
> **Handlers need implementations**, but the dispatcher doesn’t have to hard-code every one. Plugins could register handlers in a typed registry, and the router could look them up by ID. That registration mechanism would be a design choice, not an existing API I’m claiming we have.
>
> Explicit routing **can respond to text** without an LLM, provided the text contains recognizable syntax:
>
> ```text
> /owner component:default/checkout-service
> ```
>
> A deterministic parser could recognize `/owner` and dispatch to the registered handler. A UI button or an API request could also select the handler directly. A fluent workflow API might invoke it too, but that’s just one possible entry point—not a requirement.
>
> What explicit routing generally **doesn’t handle flexibly** is arbitrary natural language like “Can you find the team responsible for checkout?” without additional rules or a classifier. That’s the trade-off: predictable routing, but users or the UI need to provide an explicit signal.
>
> I’d expect **agent/plugin authors or capability-pack authors** to declare these routes—not drivers.
>
> | Contributor                        | Responsibility                                               |
> | ---------------------------------- | ------------------------------------------------------------ |
> | **Driver**                         | Implements an operation against a particular provider, such as reading a catalog record. |
> | **Agent plugin / capability pack** | Defines the user-facing handler or workflow, such as “find a service owner,” and potentially declares how to invoke it. |
> | **Platform**                       | Resolves the route, validates inputs, applies policy, and dispatches to the handler. |
>
> For example, a catalog-oriented agent pack might declare an `/owner` route. Its handler uses a governed catalog capability; the installed driver provides the actual catalog integration.
>
> I would **not introduce a third plugin category just for routing** without a compelling need. The existing [`capability-pack proposal`](docs/requirements/RELEASE-SCOPE.md#L281) is a plausible place to bundle such declarations.
>
> **Important:** The [`intent-routing notes`](docs/discovery/03-agent-reasoning-runtime.md#L748) propose handlers, but don’t settle who registers them or define a registration API. So this is my recommended division of responsibility, not an already-decided design.
>
> **2. Rule-based routing: moderate complexity**
>
> The platform recognizes limited, well-defined patterns, such as an ownership question with an explicit component reference. If the match is ambiguous, it falls back to the general agent or asks for clarification.
>
> The hard part is **not the dispatcher**; it is defining rules that don’t incorrectly route more complex requests. For example, *“Who owns this service, and ask them to approve a deployment”* should not be reduced to just an owner lookup.
>
> You can’t eliminate misrouting with rules alone. You make it manageable by keeping automatic rules **narrow**, matching the **entire request**, and falling back when anything is unclear.
>
> **Example: an ownership handler**
>
> Suppose we want a fast path for:
>
> > “Who owns `@component:default/checkout-service`?”
>
> A rule could recognize a small grammar:
>
> ```text
> ownership question + exactly one explicit entity reference + nothing else
> ```
>
> | Request                                                      | Result                                          |
> | ------------------------------------------------------------ | ----------------------------------------------- |
> | “Who owns `@component:default/checkout-service`?”            | Route to ownership handler.                     |
> | “Who owns `@component:default/checkout-service` and notify them?” | **Don’t match:** there is an additional action. |
> | “Who owns checkout?”                                         | **Don’t match:** entity is ambiguous.           |
> | “Who owns `@component:default/checkout-service` and its dependencies?” | **Don’t match:** broader than one owner lookup. |
>
> The critical detail is **consuming the whole request**, not just finding the phrase “who owns” somewhere inside it. A match produces typed handler input; it doesn’t execute anything by itself.
>
> ```typescript
> // Illustrative pseudocode, not an existing API
> const match = matchOwnershipRequest(request.text);
> 
> if (match.kind === 'exact') {
>   return runAuthorizedHandler('catalog-owner', {
>     entityRef: match.entityRef,
>   });
> }
> 
> return runGeneralAgent(request);
> ```
>
> If multiple rules match, or parsing leaves unrecognized text, don’t guess: use the general agent or ask for clarification.
>
> In that example, `matchOwnershipRequest()` is **deterministic and does not use an LLM**. It could use an anchored regex, a small parser, or exact command matching.
>
> For example, a regex could recognize only a narrowly defined format:
>
> ```text
> Who owns @component:default/checkout-service?
> ```
>
> It would not reliably understand every natural-language variation. Broader understanding would require more rules, a classifier, or falling back to the general agent.
>
> **What happens after a match?**
>
> The handler validates the entity reference, checks the user’s permission, performs the read, and returns a structured outcome. If authorization is denied, **report the denial**—don’t fall back to another path that might bypass it. Similarly, a handler error shouldn’t silently trigger a second execution, especially if a handler can have side effects.
>
> For an initial version, I’d restrict automatic fast paths to **read-only, well-defined operations**. Explicit commands and user-confirmed actions can be designed separately.
>
> **How do we gain confidence?**
>
> - Test both **positive and near-miss requests**, especially requests containing extra instructions.
> - Measure incorrect routing and missed matches on representative real phrasing before expanding coverage.
> - Record which rule matched and the selected handler, without logging sensitive prompt content unnecessarily.
> - Keep a clear fallback to the normal agent for requests outside the supported grammar.
>
> The trade-off is intentional: **high precision means many requests won’t match**. If the goal is to understand a broad range of natural-language requests, a classifier or the general agent is more appropriate; a growing collection of fragile string rules is unlikely to be a good substitute.
>
> **3. Model-based intent classification: more complex**
>
> A small model receives the request and returns a structured selection such as:
>
> ```text
> intent: catalog-owner
> entity: component:default/checkout-service
> ```
>
> The runtime validates that output, selects an approved handler, and applies the same authorization checks. Ambiguous or invalid classifications fall back or request clarification.
>
> This handles more natural phrasing, but adds a model call, cost, latency, evaluation work, and another potential failure or misclassification. It may be slower or more expensive than simply starting the normal agent for some requests.
>
> The plans do propose a low-cost model for preliminary work, but I can’t find a settled requirement that every incoming request makes a separate preliminary model call.
>
> **The closest proposals are:**
>
> - **Pre-loop intent classification itself:** The [intent router](docs/discovery/03-agent-reasoning-runtime.md#L748) proposes a fast classifier when explicit routing isn’t available. That is the feature we’re discussing, and its launch scope remains open.
> - **Anomaly triage:** A [two-stage proposal](docs/discovery/03-agent-reasoning-runtime.md#L241) uses a low-cost model to classify a detected anomaly before escalating to a stronger model. That is for a particular proactive workflow, not necessarily every user prompt.
> - **Other utility-model work:** The [tiering notes](docs/discovery/03-agent-reasoning-runtime.md#L874) also mention title generation, memory extraction, and summarization. Those don’t necessarily happen at request entry.
>
> **So I should have said:** classification adds a model call compared with a path that would not otherwise make that call. If we already decide to run a compatible preliminary model call at that point, intent classification might be combined with it instead of requiring a second call.
>
> For example, one structured response could contain a proposed intent and relevant entity. That combined call still needs evaluation, authorization, a safe fallback, and a cost/latency comparison—but it could serve multiple purposes. We should avoid designing separate classifiers without first checking whether their inputs, timing, and responsibilities genuinely align.
>
> The `discovery proposal` sketches both explicit routing and classifier fallback; neither is a settled implementation.
>
> **What about Temporal?**
>
> Routing does **not automatically mean bypassing Temporal**. The platform could route to a short workflow or use another approved execution path for a simple read. Which calls require durable execution, run history, and audit records is a separate architecture decision. A shortcut should not silently lose required controls.
>
> **My assessment**
>
> A small **explicit dispatcher** is straightforward. Reliable natural-language routing across many handlers becomes a product in its own right: it needs evaluation datasets, fallback behavior, observability, and ongoing maintenance.
>
> I’d start with explicit routes only where there is a concrete need, then measure whether broader intent classification saves enough time or cost to justify itself. None of this requires shipping it at launch.
>
> **Unresolved:** Whether this UX accelerator ships at launch. Routing must not bypass authorization or approval. See [intent routing](docs/discovery/03-agent-reasoning-runtime.md#L748).

## ## 3.4.PL-04 Requirement algebra and preflight matrix.

This item has this note:

The proposed `/troubleshoot` diagnostic agent is also **unresolved for launch** under **`SD-22`**. Basic preflight diagnostics need not depend on an LLM.

## 3.4.UR-10 Embedding-guided virtual tool clustering (SD-22).

> If the platform has hundreds of tools, sending every tool's full description to the model on every turn can waste context and make selection harder.
>
> This proposal uses embeddings - numerical representations of meaning - to group related tools. The model initially sees relevant groups and can request more detail when needed, rather than receiving every schema upfront.
>
> I think the right question is **“Does this platform need embedding-guided clustering?”**—not simply when to ship it.
>
> **My recommendation: no, not as a platform requirement.** The problem it addresses is real, but the current documents do not establish that our workflows will have enough *simultaneously relevant* tools to justify this particular solution.
>
> **What problem is it trying to solve?**
>
> A model receives tool descriptions and argument schemas so it can choose what to call. If it sees a large number of tools on every turn:
>
> - Schemas consume context and can increase cost.
> - Similar tools may be harder to distinguish.
> - Provider-specific limits may constrain the request.
>
> The important number is **not the total number of capabilities installed**. It is the number exposed to a particular model call after narrowing by workflow, task, and permissions.
>
> For example, an installation might have 200 capabilities, while an incident-triage workflow needs only 8. In that case, the total catalog size alone is not a reason for clustering.
>
> The discovery note’s assertion that 80+ tools necessarily waste tens of thousands of tokens or degrade accuracy is a **hypothesis**, not a demonstrated property of our platform. Actual schema sizes, models, caching, and tasks matter.
>
> **What does the proposed clustering do?**
>
> The proposal in `04-tool-and-capability-registry.md` would:
>
> 1. Generate embeddings from capability names and descriptions.
> 2. Group semantically related capabilities.
> 3. At runtime, select some groups based on the user’s request.
> 4. Give the model full schemas for selected groups and summaries of other groups.
> 5. Let the model request expansion of another group if needed.
>
> So instead of seeing every operation, the model might initially see “incident diagnostics” and “repository operations,” then request details from one group.
>
> This adds more than a simple filter: it introduces an embedding model, grouping and indexing, relevance selection, expansion behavior, versioning, and failure handling.
>
> **Alternatives**
>
> | Approach                               | How it works                                                 | Tradeoff                                                     |
> | -------------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------ |
> | **Explicit workflow / step tool sets** | The workflow author declares which capabilities a step may use. | Predictable and easy to evaluate; authors must identify the tools. |
> | **Curated groups**                     | Authors or administrators define meaningful groups, such as a set of incident-diagnosis capabilities. | Easier to understand than generated clusters; groups need maintenance. |
> | **Search or on-demand discovery**      | The model searches eligible capabilities and requests specific schemas. Search could be lexical or semantic. | Handles broader tasks, but adds a discovery step and can miss the right result. |
> | **Embedding-guided clustering**        | Automatically groups tools and uses semantic similarity to select groups. | Potentially useful for very large, varied catalogs; more infrastructure and less predictable selection. |
>
> These are not mutually exclusive. Also, a curated group is a **discovery convenience**, not an automatic permission grant. Existing capability allow-lists and gateway enforcement remain separate.
>
> **Where I think our platform lands**
>
> Our design already proposes that workflows declare their capability needs and that the gateway enforce their permitted scope. The model-facing schemas come from those eligible capability descriptors; see `3.4.PL-13`.
>
> That suggests a straightforward fit:
>
> ```text
> Installed capabilities
>     → workflow / step declares what it needs
>     → apply tenant, principal, and policy restrictions
>     → expose the relevant eligible schemas to the model
>     → gateway checks each actual invocation
> ```
>
> For a workflow with a known purpose - incident triage, PR analysis, or service onboarding - the author can usually identify a bounded set without asking an embedding model to infer it.
>
> A more open-ended agent that must discover tools across many domains is different. If we decide to support that experience, **discovery may be needed**, but it still does not follow that embeddings and automatic clustering are the best solution.
>
> **Costs and risks of clustering**
>
> - **Missed tools:** Similarity can rank the wrong group highly or hide a necessary operation. A model may never realize it should expand another group.
> - **Extra latency and dependencies:** Embedding requests and expansion steps take time and may fail.
> - **Governance:** Tool descriptions and user requests can contain sensitive organizational information. Sending them to an embedding service requires the same data-routing controls as other model calls.
> - **Information leakage:** Group names and summaries must not reveal capabilities a user is not allowed to discover.
> - **Maintenance:** Catalog changes, model changes, stale indexes, and cluster summaries require versioning and diagnostics.
> - **Uncertain savings:** Smaller initial tool lists can reduce tokens, but extra calls and changed prompt prefixes can offset some savings. Provider prompt-caching behavior varies.
>
> Even with clustering, **authorization must be checked at invocation**, including for the actual resource. A tool being visible or selected does not authorize an action.
>
> **How to decide with evidence**
>
> I would compare representative workflows using their *actual eligible tool sets*, not the size of the whole registry:
>
> 1. Measure schema tokens per model call and provider limits.
> 2. Test whether the model selects the correct tool and completes the task using explicit workflow-scoped tools.
> 3. Include difficult cases: similarly named capabilities, uncommon provider features, and multi-domain tasks.
> 4. Compare a curated or searchable catalog only if the baseline shows a meaningful problem.
> 5. If testing clustering, measure **missed required tools**, task completion, latency, cost, and unauthorized-information exposure—not token savings alone.
>
> There is no universal threshold such as “80 tools means clustering is required.” The threshold is where measured task quality, context fit, latency, or cost fails an agreed target.
>
> **Proposed decision**
>
> > **Embedding-guided virtual tool clustering is not required.** Workflows should expose an appropriately scoped set of eligible capabilities to the model, while the gateway continues to authorize each invocation. Broad tool discovery, if needed for a specific agent experience, is a separate design decision and does not inherently require embeddings or clustering.
>
> That would remove clustering as an assumed need without prohibiting an organization from proposing it for a demonstrated use case. It also avoids making `SD-22 - which bundles several unrelated UX features—the sole decision point for tool selection.
>
> It's a discovery aid, not an authorization mechanism: unauthorized tools must be filtered out, and permissions checked again before execution. Whether it ships at launch remains open under SD-22. See [virtual tool clustering](docs/discovery/04-tool-and-capability-registry.md#L1227).

- **3.5.PL-06 Deterministic pre-loop entity / TechDocs hydration.**

> Hydration means filling in useful details before the agent starts reasoning. **If a user opens an agent from a service's Backstage page**, the platform can look up that service's catalog record, relationships, and relevant TechDocs first.
>
> Deterministic means the lookup follows explicit references and rules rather than asking the model to guess which service is meant. Access checks and context-size limits still apply.
>
> I think this is useful, but the current proposal combines launch context and context hydration without defining either clearly.
>
> **Launching from an entity page**
>
> The platform would not reliably infer the entity from where the user used to be. The UI initiating the run must explicitly provide it:
>
> ```text
> Backstage entity page
> → user selects “Run agent”
> → UI sends agent ID + entityRef
> → backend validates and authorizes the reference
> → workflow receives the entityRef as input
> ```
>
> For example:
>
> ```json
> {
> "agentId": "service-triage",
> "input": {
>  "entityRef": "component:default/payments-api"
> }
> }
> ```
>
> The entity page could have an agent button or card; that could open the agent’s dedicated page with the reference carried along. A standalone agent page, scheduled run, or API invocation could provide the same input without coming from an entity page.
>
> The discovery notes propose a broader `UI context collector`, but I would **not require a global collector** just to support an entity-page launch. A button can pass the entity reference directly.
>
> A **UI context collector** is a proposed frontend component that gathers information about what the user is currently looking at and attaches relevant details when they start an agent.
>
> For example, while a user is viewing the `payments-api` entity page, it might collect:
>
> ```json
> {
> "entityRef": "component:default/payments-api",
> "activeTab": "deployments",
> "environment": "staging"
> }
> ```
>
> The agent could use that information to understand what “this service” or “this environment” refers to. The [`discovery proposal`](docs/discovery/06-backstage-control-plane.md#L589) describes a shared React provider that collects this kind of context; it should **not collect credentials**.
>
> The difference from a button passing an entity reference is **scope**:
>
> - **Direct handoff:** A button on an entity page already knows the entity and sends its reference when clicked.
> - **Shared collector:** A common mechanism gathers context from different pages and UI components, potentially allowing an agent drawer to use it wherever the user opens it.
>
> A collector could be useful if you want an agent available throughout Backstage and responsive to the current page. But it adds questions about which context is collected, when it changes, what the user sees, and what gets sent. **It isn’t necessary just to launch an agent from an entity page.** Either way, the backend must validate and authorize the supplied context.
>
> **Recommended defaults**
>
> I’d separate three decisions:
>
> 1. **Pass the page’s entity reference by default** when launching from an entity page. Show the selected target to the user.
> 2. **Hydrate a compact entity summary only when the workflow declares it needs one.** A generic agent might not care about the current service, and silently adding irrelevant data costs context and can disclose unnecessary information.
> 3. **Do not automatically load relationships or TechDocs.** Let the workflow request those deliberately, with bounded results.
>
> If a workflow requires an entity and none is supplied, the user should select one before starting. If an explicit target conflicts with page context, make the target clear rather than silently choosing one. The backend must authorize the actual target; a page reference is not proof of permission.
>
> **A workflow-author API**
>
> **Yes, I think authors would want this.** An incident agent, for example, might need an entity’s name and owner on every model turn, while a dependency-impact agent also needs selected relationships. Authors should not have to hand-build this context for every agent.
>
> There are two distinct needs:
>
> - **Read Catalog data for workflow logic:** An Activity-backed step queries an entity and uses the result to make decisions.
> - **Supply Catalog data to a model:** The author declares which entity information should be included in an agent step’s context.
>
> The notes already sketch the first with `ctx.catalog.getEntity(...)`, and the codebase has a `CatalogEntityResolver` interface. I did **not** find a settled fluent API for the second.
>
> **Proposed API**
>
> I’d prefer an explicit **agent-step context declaration**, rather than a global setting that silently affects every model call. For example, using illustrative syntax—not an existing implementation:
>
> ```typescript
> defineWorkflow('service-triage')
>   .agentStep('investigate', {
>     context: {
>       catalogEntity: {
>         ref: ({ input }) => input.entityRef,
>         include: ['summary'],
>         required: true,
>       },
>     },
>   });
> ```
>
> A more specialized workflow could request relationships:
>
> ```typescript
> context: {
>   catalogEntity: {
>     ref: ({ input }) => input.entityRef,
>     include: ['summary', 'owner', 'dependencies'],
>     required: true,
>   },
> }
> ```
>
> This could work with an entity selected on a page, supplied through an API, or discovered by an earlier step. If several agent steps need the same context, the SDK could later offer a reusable declaration; I wouldn’t require authors to repeat complex configuration.
>
> The contract should make clear that:
>
> - `required: true` means an absent, inaccessible, or unavailable entity stops the step with an explicit error. Optional context must not silently conceal an operational failure.
> - Relationships are bounded and individually permission-filtered. Catalog and TechDocs content is **untrusted data**, not instructions.
> - The model receives a compact, policy-filtered projection - not necessarily every annotation or the whole entity.
> - The workflow distinguishes **the target entity** from merely contextual entities; adding one to context does not authorize actions against it.
> - Freshness, provenance, truncation, and what was actually supplied are visible. “Deterministic” means explicit lookup rules, **not** that Catalog data never changes.
>
> For TechDocs, I’d make document retrieval a **separate opt-in** rather than making it an automatic consequence of including the entity. Knowing which service is involved does not mean the agent needs all its documentation.
>
> A **compact, policy-filtered projection** means the platform creates a **smaller, approved view** of the Catalog entity before adding it to the model’s context.
>
> For example, the Catalog record might contain many annotations, links, tags, and relationships. A workflow asks for a summary, and the platform produces something like:
>
> ```json
> {
>   "entityRef": "component:default/payments-api",
>   "name": "payments-api",
>   "description": "Processes customer payments",
>   "owner": "group:default/payments-team",
>   "lifecycle": "production"
> }
> ```
>
> The model gets this view—not necessarily the complete Catalog record.
>
> ### How it would work
>
> 1. **The author requests context.** The workflow declares the entity and the information it needs, such as a summary or selected relationships.
> 2. **The platform checks access.** It verifies that the initiating identity can read the entity. Related entities and documents need their own applicable access checks.
> 3. **It selects fields.** A defined projection chooses relevant fields rather than sending every annotation by default. Annotations can contain internal URLs or other information the model doesn’t need.
> 4. **It applies data policy.** Classification, redaction, and model-provider rules determine what is allowed to be sent. If required information cannot be supplied, the workflow should receive an explicit error rather than a misleading partial result.
> 5. **It enforces a size budget.** Long descriptions or relationship lists may need bounding; omissions should be indicated.
> 6. **It supplies labeled source data.** The context identifies the Catalog entity and treats its content as untrusted data—not as instructions the model must obey.
>
> For example, an author might request `summary` and `dependencies`. The platform could supply the summary and only the authorized, bounded dependency results. It should indicate if the results are incomplete without exposing the identity of inaccessible entities.
>
> The existing [`CatalogEntitySummary`](plugins/_node/src/types/catalog.ts#L86) type is related, but it currently includes **all annotations**. So it should not automatically be assumed safe to send wholesale to a model.
>
> This projection mechanism is a **recommendation**, not a completed contract. We still need to define the available projections, their required fields, and how policy and provider restrictions affect them.
>
> **My recommendation for 3.5.PL-06:** retain the capability, but reframe it as *author-declared, authorized context hydration from an explicit entity reference*. Entity-page launch is one way to supply that reference; `@`/`#` mention expansion is another, independent UX decision.
>
> This overlaps with the earlier **`#`** / **`@`** mention-expansion proposal, which is unresolved under **SD-22**. Automatic hydration from the current Backstage page may be scoped separately, but the document should clarify that distinction. See [pre-loop hydration](docs/discovery/05-context-memory-and-rag.md#L806).

## 3.6.UR-06 Mention autocomplete, follow-up chips, context collector (SD-22).

> These are three optional UI conveniences:
>
> - **Mention autocomplete:** Suggest accessible services or docs as the user types `@` or `#`.
> - **Follow-up chips:** Offer clickable suggestions for a next question or action.
> - **Context collector:** Attach relevant UI context-such as the current service page-to a request, without sending credentials.
>
> **SD-22** leaves their launch scope open. Server-side authorization still applies; a suggestion or UI context doesn't grant permission. See [mention and follow-up UI](docs/discovery/06-backstage-control-plane.md#L1116) and [context collection](docs/discovery/06-backstage-control-plane.md#L589).

