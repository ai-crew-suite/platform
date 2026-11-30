# Workflow Builder Analysis

## Purpose and evidence

This analysis compares the Workflow Builder editor and reference execution stack with the Platform's **proposed**, not necessarily implemented, architecture. The immediate context is the run inspector and DAG visualizer, [3.6.PL-05](../requirements/RELEASE-SCOPE.md#36-subsystem-06---backstage-control-plane--surface-layer). Visual workflow authoring is a separate product decision.

The code observations below are based on the local Workflow Builder clone at commit [`c838420d61bdaa1e343b3ad46560b92b0beb29fa`](https://github.com/synergycodes/workflowbuilder/tree/c838420d61bdaa1e343b3ad46560b92b0beb29fa). Links to its code are pinned to that revision; links to its website describe the public documentation, which can change independently. This is a source and documentation review, not a deployment, performance, accessibility, or security certification.

Our [discovery notes](../requirements/00-INDEX.md) contain proposals and sometimes conflicting design ideas. A proposal mentioned here is not an implemented guarantee or a newly approved launch commitment.

## Executive summary

1. **Yes, Inngest, Camunda, and AWS Step Functions are potential alternatives to Temporal in Workflow Builder's reference architecture**, not services that must run alongside Temporal. However, the vendor's [reference-stack page](https://www.workflowbuilder.io/reference-stack) identifies Temporal as shipped and the other three as integrations welcoming contributions. Do not assume ready-made adapters exist or that the engines have equivalent semantics.
2. Workflow Builder is a **visual editor SDK**, plus optional plugins and an open reference backend/Temporal worker. The editor can be separated from that backend. Its use of React Flow is relevant to our inspector, even if we never adopt the Workflow Builder SDK or a visual editor.
3. Most major runtime ideas are **already proposed in our discovery**: a generic Temporal graph interpreter, per-node Activities, live events, branch highlighting, durable human gates, and a run inspector. Workflow Builder is most useful as a concrete reference for **operator experience, snapshot-to-canvas mapping, and edge cases**, rather than a replacement architecture.
4. The highest-value refinements are: show the **definition actually executed**; make canvas and timeline tell the same story; distinguish skipped, waiting, failed, disconnected, and cancelled; provide a clear path from a waiting node to its human task; and make replay/reconnection and projection completeness explicit.
5. Do **not** copy the reference backend's governance or execution assumptions. Its default auth is explicitly development-only; its tenant context is a no-op; its published JSON is overwritten rather than kept as an immutable version history; and its approval edits have important limitations. Our planned identity, tenant isolation, gateway, audit, retention, and Temporal requirements remain essential.
6. **Recommendation:** evaluate React Flow directly for a read-only Backstage run view first. Compare Workflow Builder SDK as a separate build-vs-buy option if its editor and extension features are needed; verify license, accessibility, single-instance behavior, design-system integration, and the graph-model fit before adoption.

## 1. Workflow Builder architecture and engine alternatives

### 1.1 How the pieces fit together

```text
Workflow Builder reference stack

React Flow-based SDK / AI Studio
  - edit a diagram; view a run; collect human decisions
           |
           | HTTP: draft, publish, execute, decisions
           | SSE: execution snapshot and live events
           v
Reference Hono backend + PostgreSQL
  - store diagram and execution snapshot
  - map diagram JSON to execution definition
  - submit/cancel/resolve through an engine port
           |
           v
Temporal service <--> Temporal worker
                       - generic deterministic graph runner
                       - Activity per node; registered node executors
                       - persist events -> PostgreSQL -> SSE -> canvas
```

Sources: [Temporal integration guide](https://www.workflowbuilder.io/docs/guides/use-with-temporal/), [reference backend](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/apps/backend/README.md#architecture), and [execution port](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/packages/execution-core/src/ports/workflow-engine.port.ts).

The *diagram* is editor data; the backend maps it to a runtime execution definition. Temporal stores workflow execution history and schedules Activities; the reference application's PostgreSQL tables hold workflow JSON, execution snapshots, and events. These are different kinds of state, not interchangeable stores.

### 1.2 Are the other engines Temporal alternatives?

Yes, **in the sense of alternative engines behind an integration**, subject to an adapter and compatible design:

| Candidate | Potential role | Important qualification |
| --- | --- | --- |
| Temporal | Current reference integration; durable workflow coordination and Activities. | Also our chosen execution authority. |
| Inngest | An event-driven function/workflow execution alternative. | Workflow Builder lists it as a contribution opportunity, not a shipped adapter. |
| Camunda | A process orchestration alternative, useful when BPMN modeling and enterprise process requirements matter. | Workflow Builder lists it as a contribution opportunity; its diagrams do not automatically become BPMN-compliant process models. |
| AWS Step Functions | AWS-managed state-machine execution alternative. | Workflow Builder lists it as a contribution opportunity; mapping to AWS state machines and services has its own constraints. |

These are not necessarily drop-in replacements. A compatible adapter must account for **durable waits and decisions, failure and retry behavior, idempotency, cancellation, parallel joins, payload limits, history/replay, versioning, and observability**. The vendor describes three ports as the integration seam; the actual [lifecycle interface](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/packages/execution-core/src/ports/workflow-engine.port.ts) exposes submit, cancel, and node resolution, so claims about equivalent engine features require implementation and tests, not just matching interface names.

An organization could intentionally integrate more than one orchestration system, but that is a different architecture with explicit ownership and handoff rules. This analysis does **not** recommend changing our Temporal decision or adding multiple engines.

## 2. Our planned architecture versus the reference

| Area | Workflow Builder evidence | Our current direction | Assessment |
| --- | --- | --- | --- |
| Authoring | Canvas, palette, property forms, templates, JSON diagram. [Editor docs](https://www.workflowbuilder.io/docs/overview/features/node-library/). | Typed TypeScript fluent builder and compiled Graph IR; [authoring proposals](../discovery/01-workflow-authoring-sdk.md#typed-workflowbuilder-graph-ir-workflowblueprint--agentcontext-surface). | **Different capability.** A visual editor is not required for a read-only run graph. |
| Runtime | Generic graph scheduler, node Activities, worker-side executors and Temporal integration. [Runner](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/packages/execution-core/src/graph-runner.ts). | Generic interpreter, Activities, controlled loops, children, waits, and replay-safe changes; [execution proposals](../discovery/02-durable-execution-engine.md). | **Overlap, but ours requires richer semantics.** Do not assume its runner supports our graph. |
| Run display | Saved execution graph, node/edge overlays, log, decision form, reopening by URL; [AI Studio](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/apps/ai-studio/README.md). | Basic inspector and DAG under 3.6.PL-05; advanced widgets remain an SD-16 question. [UI discovery](../discovery/06-backstage-control-plane.md#dynamic-branch-highlighting-in-the-backstage-dag-visualizer). | **Overlap; stronger concrete UX examples.** Define the minimum run-view contract. |
| Revisions | One mutable draft, one overwritten published JSON, plus a snapshot for each execution. [Schema](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/apps/backend/src/db/schema.ts), [publish and execute](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/apps/backend/src/routes/workflows.ts#L138). | Immutable definition revision identity, 3.1.PL-05; Temporal replay-safe versioning, 3.2.PL-08. | **Adopt snapshot-to-run idea, not its complete version model.** |
| Human decisions | Durable wait with actions, editable fields, and engine-side duplicate refusal. [Decision endpoint](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/apps/backend/src/routes/decision.ts). | Authenticated approval/clarification endpoints, durable waits, authorization, separation of duties and policy; [approval discussion](../requirements/RELEASE-SCOPE.md#36-subsystem-06---backstage-control-plane--surface-layer). | **Useful form patterns; materially stronger policy and correctness needed.** |
| Events and streaming | PostgreSQL events with sequence, snapshot on stream open, database drain after subscription, live updates. [Stream route](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/apps/backend/src/routes/executions.ts#L120). | Authenticated, tenant-scoped stream, `Last-Event-ID`, durable replay and handover; 3.6.PL-02. | **Similar problem, different contract.** Its snapshot replay is not our cursor resume protocol. |
| AI and tools | AI Studio uses Vercel AI SDK, optional web search and a bounded multi-step tool loop within one Activity. [AI executor](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/apps/execution-worker/src/activities/ai-agent.ts). | Vercel AI SDK with single-turn stepping; governed tools through `CapabilityGateway`. See 3.2.PL-02 and [SDK reconciliation](../discovery/01-workflow-authoring-sdk.md#fluent-sdk-module-map--compiler-serialization-boundary). | **Shared library, not equivalent agent architecture.** Preserve our approval and capability boundaries. |
| Identity and isolation | Extensible auth/tenant ports, but bundled allow-all and no-op defaults. [Backend warning](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/apps/backend/README.md). | Backstage identity and permissions, tenant fencing, gateway, redaction and audit. | **Reference only; not production-ready for our security model.** |

## 3. Detailed findings and recommendations

### 3.1 Display the graph that this run actually used

**What Workflow Builder does.** At execution start the backend stores the selected diagram JSON in the execution row. A run URL retrieves this snapshot and opens it read-only, then reconstructs its status and log from events. Changes to the current draft do not change what an existing run is supposed to show. See [execution creation](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/apps/backend/src/routes/workflows.ts#L198) and [opening a run](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/apps/ai-studio/README.md#opening-a-workflow-or-a-run-from-the-url).

**Why it matters.** A graph of today's definition can be misleading for a run that began last week: nodes, edges, prompts, and approval settings may have changed.

**Our gap/refinement.** We already propose immutable definition revisions, but the inspector should explicitly resolve the **run-pinned revision**, not the latest registration. Decide what sanitized, versioned visualization projection is retained if old deployment code is unavailable. It may be a stored IR projection or a resolvable immutable revision; it need not duplicate executable code or sensitive configuration. Record the relevant version/digest and stable node IDs. Include state/IR version and worker or build identity where needed to understand what executed; separately define behavior if a permitted migration changes an in-flight run.

**Important distinction.** The reference backend has a draft and a single `publishedJson` field, overwritten on publish. Its per-run snapshot preserves that run's diagram, but the schema shown is **not an immutable, browsable revision history**. Our revision identity and rollback/evaluation needs are broader. A revision ID also does not by itself solve Temporal replay compatibility.

### 3.2 Treat the timeline and graph as two views of one run

**What Workflow Builder does.** AI Studio derives node state from events, renders running/waiting/completed/failed/skipped overlays, displays an execution log, and derives edge appearance from source port and target state. The log shows skip reasons and incomplete paths. Sources: [projection store](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/apps/ai-studio/src/stores/use-execution-store.ts), [node overlay](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/apps/ai-studio/src/components/execution/node-run-status.tsx), [edge state](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/apps/ai-studio/src/components/execution/edge-run-state.tsx), and [log panel](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/apps/ai-studio/src/components/execution/log-panel.tsx).

**Already planned.** Our discovery describes branch highlighting, loop containers, parallel tracks, and outcome indicators; see [visualizer proposals](../discovery/06-backstage-control-plane.md#dynamic-branch-highlighting-in-the-backstage-dag-visualizer). The run inspector is core; the advanced widgets are still an SD-16 decision.

**Recommended core behavior:**

- Select a timeline entry to locate its node; selecting a node shows its relevant events, errors, safe outputs, and human tasks. Retain a usable text/list view when a graph is too large or inaccessible.
- Distinguish **not yet reached**, **running**, **waiting**, **completed**, **failed**, **skipped with reason**, and **unknown/incomplete projection**. Never imply that an unobserved node was skipped merely because a run failed.
- Display the chosen edge only when the runtime recorded the route. A downstream node reached through a different incoming edge does not prove that a given edge was taken.
- Label both engine state and meaningful business outcome. An explicitly rejected proposal is not necessarily a technical failure; conversely a completed Temporal execution is not proof of business success.
- Use text, icons, and accessible names in addition to color; test keyboard navigation, focus, contrast and screen-reader access rather than assuming a library provides full compliance.

**Our extra complexity.** A `nodeId`-only map like the reference store is insufficient for our bounded loops, retry attempts, dynamic parallel items, child workflows and `continueAsNew`. Define an occurrence identity, for example `(logicalRunId, graphRevision, nodeId, executionPath, iteration, attempt)`, with an explicit identity scheme for child runs and Temporal run rollover. Aggregate statuses for overview, but make each occurrence drillable. Not every field must appear in every event; define which are required for each event type.

### 3.3 Define event replay, incompleteness, and transport failure honestly

**What Workflow Builder does.** The reference stream sends a snapshot containing stored events, then subscribes to notifications and drains the database again from the last sequence, closing a snapshot-to-subscribe race. The drain is serialized. The browser rebuilds the same projection from the snapshot and treats lost connectivity as `disconnected`, not as a failed workflow. See [stream implementation](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/apps/backend/src/routes/executions.ts#L165) and [stream adapter](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/apps/ai-studio/src/adapters/execution-stream-adapter.ts).

**Our position.** [3.6.PL-02 and the discovery proposal](../discovery/06-backstage-control-plane.md#sse-reconnection-last-event-id--live-tail-handover) already call for authenticated cursor replay and gapless live handover. Workflow Builder demonstrates one useful *catch-up after subscribe* implementation pattern, but its route sends a fresh full event snapshot and does not establish our `Last-Event-ID` contract. Do not claim equivalent reconnect behavior.

**Refinements to specify and test:**

1. Define the authoritative event source, cursor scope and ordering; stable event IDs; duplicate handling; retention and what happens when a requested cursor has expired.
2. Test an event arriving during replay-to-live handover, duplicate delivery, client reconnect, multiple server replicas, terminal event/status races and connection loss. Do not claim end-to-end exactly-once delivery.
3. Bound snapshot and history sizes with pagination or compacted projections plus a cursor, particularly for long runs and streamed model output. Keep ephemeral token deltas separate from durable operational/audit records where appropriate.
4. Clearly show **disconnected**, **reconnecting**, **projection incomplete**, and **run still executing** as different states. A browser tab closing must not cancel the run.
5. Define reconciliation when the projection misses or fails to persist an event. Temporal is execution authority, but only facts actually present and retained in an authoritative source can be reconstructed. Audit has its own durability guarantees.

The reference runner explicitly treats some event/status writes as advisory and can swallow a skipped-node event failure ([runner](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/packages/execution-core/src/graph-runner.ts#L163)). Its UI events should not be mistaken for a complete compliance audit trail.

### 3.4 Human decision UX: useful, but not a complete approval system

**What Workflow Builder does.** A waiting node offers a decision form in the properties panel; it can show proposed fields as hidden, read-only, editable, or required, route different actions to different ports, and request a reason. Its UI focuses the relevant form and preserves local drafts for a wait. The backend checks the request against the stored run snapshot and the Temporal workflow validates whether the node is waiting or already resolved. See [AI Studio decision behavior](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/apps/ai-studio/README.md#what-this-is) and [Temporal wait handler](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/packages/temporal/src/workflow/run-workflow.ts#L59).

**Already planned.** Our proposals cover durable approval/modify/reject, validation, TTL, and separation of duties; see [approval surface](../discovery/06-backstage-control-plane.md#backstage-hitl-action-hub-panel--signed-signal-validation) and 3.6.PL-03. Clarifications are a separate interaction, not approvals.

**Useful additions/refinements:**

- Show the exact proposal and permitted actions; make the pending item findable both in the run and through an authorized task inbox. Focus the decision form from the graph/timeline; show reason requirements and validation errors.
- Bind a decision to **tenant, run, unique wait/attempt, proposal or artifact digest, and authenticated approver**. Validate the entire submitted and resulting payload on the server. An edit that changes the proposed effect must produce a new validated preview and, where required, a fresh approval.
- Specify a single winning resolution, stale-response behavior and idempotency keys; distinguish “already resolved by another person” from “your retry of the same accepted request.” A delivery timeout is ambiguous until reconciled with the authority. Notify/refresh other viewers and make their stale forms non-actionable.
- Determine policy authority, eligibility/routing, requester exclusion when required, expiry and escalation, and whether multiple approvals are needed. A list of permissions alone does not necessarily enumerate approvers.

**Do not copy the demo as-is.** Its decision route records `resolvedBy: 'human'`, not a verified individual; its README says it does not enforce a different reviewer. It refuses configured deadlines and the rerun-source effect. The request's attempt check is not atomic with engine delivery and the workflow wait is keyed only by node ID. Its backend validator checks edit presence/editability and structural constraints but explicitly does **not** validate edited values against their declared types; its README also says edits are recorded as a patch and not generally applied to the source output. See [decision validation](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/apps/backend/src/domain/decision/validate-submitted-decision.ts#L123) and [backend decision contract](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/apps/backend/README.md#deciding-post-apiexecutionsiddecision). UI affordances are not authorization, full validation, or a verified change.

### 3.5 Separate workflow status, connection status, stop, and reset

Workflow Builder's UI distinguishes losing the stream from ending the run, and its **Reset** forgets the local run view rather than cancelling server execution. A stop request can be accepted before cancellation actually completes. Its documentation calls out uncertain outcomes and reopening a stream to check status: [stop and reset](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/apps/ai-studio/README.md#stopping-and-resetting-a-run).

**Recommendation:** make these concepts explicit in our inspector. “Stop requested” is not “stopped”; “close view” is not “cancel”; “disconnected” is not “failed.” Show whether an effect already happened and whether compensation is separate, pending, or failed. Reauthorize cancellation and expose an actionable error if a request is rejected or its outcome is uncertain. This complements our existing cancellation and compensation proposals rather than replacing them.

### 3.6 Static graph, runtime occurrences, and graph semantics are different things

The reference [graph runner](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/packages/execution-core/src/graph-runner.ts#L54) uses a topological scheduler: incoming edges are resolved or pruned, ready nodes in a wave execute concurrently, and unresolved cycles stall/fail. It supports branching, joins, failure policies and waiting. It waits for the entire current wave with `Promise.all` before propagating the next wave; for example, one waiting human node can delay a successor of an otherwise completed sibling. That scheduling behavior must not be silently inherited if independent progress is required.

Our proposals include bounded loops, per-item concurrency, child workflows, temporal waits, and agent turns. These can generate **multiple runtime occurrences of one static node**. A graph may be acyclic at the top level while representing an explicitly bounded loop inside a node/container. A simple node-per-Activity visualization is not a complete model for our runtime.

**Recommendation:** design the visualization as a projection of our own versioned Graph IR plus runtime occurrence events. Render loop containers and nested children as expansions rather than flattening every iteration by default. Label concurrency, joins, retries, and wait state from recorded facts. Specify scheduling semantics separately from drawing arrows; test fan-out, a paused branch next to a progressing branch, skipped paths, failure propagation, loop bounds and child runs.

### 3.7 Schema-driven fields and reusable templates

Workflow Builder pairs palette node definitions with schemas, property forms and default values. Its decision form reuses a schema to control editable fields. The [node library](https://www.workflowbuilder.io/docs/overview/features/node-library/) also offers searchable node types and prebuilt workflow templates.

**Potential value even without visual authoring:** use reviewed schemas to render run-input forms, structured artifacts and clarification/approval forms in Backstage. A reusable template could be a **registered, reviewed TypeScript workflow** with a friendly launch form, not necessarily an editable diagram. Show field descriptions, defaults, requiredness, validation and explicit error text. Validate again server-side, including cross-field and authorization rules; schemas are not policy.

**If visual authoring is later chosen:** a restricted palette of registered, versioned capabilities and approved graph constructs is a plausible direction. It requires a trusted compiler/validator and deployment/governance model. Define schema evolution, review, publish/rollback, concurrent edits, secret handling, permissions, capability and egress constraints, and unsupported constructs. Never execute arbitrary canvas JSON, generated tool code, model-selected integrations, or user-supplied closures merely because the form accepted them. Resolve whether the editor is round-trip compatible with typed TypeScript definitions or is a separate, restricted authoring surface; do not promise lossless round-tripping.

### 3.8 Layout and accessibility deserve explicit decisions

React Flow can render our graph, but **rendering is not automatic graph layout**. Workflow Builder documents an [ELK auto-layout plugin](https://www.workflowbuilder.io/docs/plugins/elk-layout/) with horizontal/vertical modes, and an [edge-routing plugin](https://www.workflowbuilder.io/docs/plugins/avoid-nodes-edges/). The vendor labels these plugins Enterprise; this is not a claim that the underlying ELK algorithm is proprietary or that we must buy the plugin.

For our read-only view, evaluate a layout algorithm separately from the canvas library. Test long labels, complex branches, loops, nested child workflows and large graphs. Consider fit-to-view, zoom, keyboard access, text alternatives, search, collapsed groups and stable positions while new events arrive. Define acceptable performance with representative graph sizes before adding advanced visualizations; layout alone does not establish accessibility or scalability.

### 3.9 Respect identity, data, and audit boundaries

The reference backend's [`AllowAllAuthPort`](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/apps/backend/src/auth/allow-all-auth-port.ts) requires explicit opt-in and warns against production. The default [`NoopTenantContextPort`](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/apps/backend/src/tenant/noop-tenant-context-port.ts) provides no multi-tenant identity. Its stream adds a tenant check only under certain conditions, while other resource scoping relies on a real auth adapter. A URL is a locator, **not authority**.

For our design:

- Authenticate and authorize each run read, snapshot, event stream, artifact fetch, cancellation and human response against the actual resource and tenant. Apply authorization on reconnect as well; consider revocation during long-lived streams.
- Native browser `EventSource` cannot set arbitrary bearer headers. Choose an authenticated transport compatible with Backstage without placing reusable bearer tokens in URLs or logs; if using cookies, address CSRF and origin controls for mutations.
- Redact and classify inputs, model/tool outputs, events, errors and artifact previews before their respective persistence/transport boundaries. A hidden form field is **not** a data-access control. Links and event payloads must not leak other tenants' data or secrets.
- Treat Temporal history, product-facing `RunStore`, artifact contents and the audit sink as distinct stores with explicit retention, deletion, access and reconciliation policies. Store references rather than uncontrolled large or sensitive payloads where appropriate.
- Maintain a separate trustworthy audit trail with verified actors and outcomes; ordinary UI progress and transient stream delivery do not satisfy that requirement.

See our [control-plane security proposal](../discovery/06-backstage-control-plane.md#sse-stream-authorization--anti-idor-control-streamrunevents) and [cross-cutting discovery](../discovery/07-nfrs-security-observability.md). The reference uses redaction at some boundaries, but its own Temporal port warns that inputs and variables can enter history unredacted. Do not infer universal data protection from an event redactor.

### 3.10 AI execution boundaries and retry costs

The reference AI node uses the Vercel AI SDK and, when enabled, web search in a bounded tool loop inside **one Activity**. It disables SDK retries so Temporal owns the Activity retry. Its code explicitly notes that an Activity retry can repeat the entire loop; it also notes that its structured model response is not independently validated against the declared output schema. See [AI Activity](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/apps/execution-worker/src/activities/ai-agent.ts#L16).

Our proposed 3.2.PL-02 instead returns control to orchestration after each model turn and routes tool execution through governed boundaries. That supports per-call authorization, approvals, idempotency and accounting, at the cost of more orchestration/history complexity. Avoid embedding a multi-step, potentially side-effecting tool loop inside a retried Activity without an explicit idempotency and recovery design. Validate structured outputs at the trusted boundary, regardless of provider promises.

## 4. React Flow directly or Workflow Builder SDK?

| Choice | Benefits | Costs / cautions |
| --- | --- | --- |
| **React Flow directly** | Narrow dependency for an inspector; our Graph IR, Backstage UI and security remain in control. No visual-authoring commitment. | We build node/edge components, state projection, layout integration, interaction and accessibility work. |
| **Workflow Builder SDK** | Existing node templates, editor shell, palette, forms, plugin/decorator surfaces and React Flow integration; can provide a concrete editor foundation if needed. | More dependencies and editor assumptions; diagram-to-IR mapping, styling and integration work; plugin/license boundaries; assess whether editor abstractions help a read-only view. |
| **Adopt/fork reference stack** | Runnable example of end-to-end execution and UX. | Significant divergence from our Temporal semantics, Backstage integration, security and governance. Not recommended as our runtime baseline. |

**Specific SDK constraints:** its [package metadata](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/packages/sdk/package.json) lists React 18/19, React Flow and Zustand peers and additional form/UI dependencies. The [SDK export](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/packages/sdk/src/index.ts#L218) explicitly describes a module-global Zustand store and one root per page; plugins also use [module-level registries](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/packages/sdk/src/workflow-builder-root/workflow-builder-root.types.ts#L53). Test isolation before embedding multiple canvases on the same Backstage page. The demo's run lock is also lifted by its editor read-only switch; our run view should not rely on that UI toggle as a security or revision-integrity boundary.

**Licensing:** the reviewed repository and SDK identify Apache 2.0; the vendor says the reference backend and Temporal adapter are in the open Community Edition. Separately, its website labels [Flow Runner](https://www.workflowbuilder.io/docs/plugins/flow-runner/) and [Auto Layout](https://www.workflowbuilder.io/docs/plugins/elk-layout/) plugins Enterprise. Do not conflate the Enterprise Flow Runner plugin with the open reference Temporal stack, or assume all listed plugins are included. Verify the exact packages, licenses, transitive licenses, notices, supported versions and commercial terms before adoption.

## 5. Suggested decisions and next steps

These are **recommendations and open design questions**, not changes to release scope:

1. **Core inspector contract:** agree on minimum run/node/edge states, a textual timeline, selection and drill-down, waiting-task access, and explicit disconnected/incomplete states. Which advanced displays belong under SD-16 remains open.
2. **Revision binding:** define what identifies the immutable executed definition and what safe graph projection remains available for an old run. Specify migration and missing-definition behavior.
3. **Runtime identity:** define stable node occurrence, branch, iteration, attempt, child and rollover correlation; determine how the graph aggregates multiple occurrences.
4. **Event reliability:** choose durable event sources and cursors, authorization, retention, snapshot/pagination, gap recovery and reconciliation; test replay-to-live races and partial failures. Keep audit guarantees separate.
5. **Human tasks:** decide policy and routing, unique wait identity, actor provenance, single/multiple approvals, timeout and ambiguous delivery handling. Decide whether editable proposals are needed and how changes create a newly validated preview.
6. **Small technical spike:** render a sanitized, representative compiled IR with React Flow; feed it simulated events for a branch, a failed retry, an approval, a parallel branch and a bounded loop. Compare actual usability, accessibility, layout and bundle impact with a limited Workflow Builder SDK prototype if visual authoring is under consideration. This is an evaluation, not a commitment to either package.
7. **Separate authoring decision:** decide whether non-developers need to compose or edit workflows at all, who may publish them, and whether that is launch scope. If yes, design a governed subset and compiler separately from the run inspector.

## 6. Second-pass findings: additional gaps and implementation lessons

This section records findings from a second source review. It intentionally focuses on points not already covered above; it does not change the engine-alternatives answer or the recommendation to evaluate React Flow directly first.

### 6.1 Make results a typed artifact/preview contract, not content guessing

**What Workflow Builder adds.** AI Studio has a dedicated Visualize node that presents upstream output as Markdown, text, JSON, a table, stat cards, a chart, or a Mermaid diagram. It supports expanded views, copying, PNG/SVG export, and lazy-loaded chart/diagram renderers. In automatic mode it infers the presentation from content, including JSON object shapes, CSV-like text, and Mermaid syntax. See the [format detector](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/apps/ai-studio/src/utils/detect-format.ts), [result card](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/apps/ai-studio/src/components/visualize/visualize-card.tsx), and [renderers](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/apps/ai-studio/src/components/visualize/renderers.tsx).

**Our gap/refinement.** The run inspector should do more than dump every `output` into a log row. Reuse the existing `ArtifactSink` direction to define a small, versioned result-preview contract: stable result/artifact ID, media type and optional preview kind, schema version, size, digest, producer occurrence, classification/redaction status, and a separately authorized content/reference fetch. A step may return several results—a summary, patch, test report, and provenance links—so do not force one implicit output renderer.

For **core**, support safe plain text, bounded structured JSON, sanitized Markdown, and artifact metadata/download links where authorized. Charts, Mermaid, rich stat cards, and image/SVG export are reasonable SD-16 candidates, not prerequisites for understanding a run. Prefer declared metadata over Workflow Builder's heuristic detection: content sniffing can misclassify prose or data, and an AI-generated value must not be able to select a privileged renderer.

Treat all result content as untrusted. Keep raw HTML disabled; apply the planned URL/image restrictions; sanitize any SVG or diagram output; bound size, nesting, row count, and render time; and lazy-load optional renderers. Workflow Builder does use Mermaid `securityLevel: 'strict'` and validates before rendering, but still inserts the resulting SVG with `dangerouslySetInnerHTML` ([diagram renderer](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/apps/ai-studio/src/components/visualize/diagram-renderer.tsx)). That is not sufficient evidence to enable Mermaid in Backstage without a separate XSS/CSP and resource-exhaustion review. Clipboard and download actions also need authorization, redaction, filename/content-type handling, and spreadsheet-formula neutralization if CSV export is later added.

### 6.2 Show effective node inputs and provenance, not just configuration and outputs

**Useful idea in the execution core.** `node_started` records the node configuration plus `visibleNodeIds`; `reconstructNodeInputs` combines those IDs with earlier completion outputs (or absorbed errors) to reconstruct what a node could read. See the [event contract](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/packages/types/src/workflow-execution/execution-events.ts#L56) and [reconstruction helper](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/packages/execution-core/src/reconstruct-node-inputs.ts). The reviewed AI Studio log does not yet expose this as a full input/data-lineage inspector, so this is an execution-core idea to build on, not a finished UI to copy.

For an agentic platform, a selected occurrence should answer: **what exact sanitized inputs, resolved parameters, context/artifact references, and upstream outputs caused this result or error?** Link each upstream value to its producing occurrence and immutable artifact digest. This is especially valuable for diagnosing an unexpected model call, a stale artifact, or a conditional branch. It complements the planned audit lineage; the inspector need not expose the complete audit record.

Do **not** adopt the helper literally. Its `find` operations select the first matching node event, which is not occurrence-safe for our loops/retries, and `visibleNodeIds` describes available outputs rather than proving which ones were actually consumed. Emit or derive a sanitized, bounded effective-input projection per occurrence, with explicit `not_retained`, `redacted`, `unavailable`, and `not_captured` states. Store large values in artifacts rather than duplicating them into `node_started` and every UI event. Workflow Builder itself warns that event payloads enter Temporal history and flags payloads over 512 KiB ([payload warning](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/apps/execution-worker/src/store-payload-warning.ts)); a warning alone is not our size or data-governance control.

### 6.3 Attempts, timing, and interrupted nodes need first-class run facts

Workflow Builder emits one `node_started` around the logical execution, while the Temporal Activity proxy can retry internally. The final error can carry an attempt number, but intermediate retry/backoff/heartbeat history is not represented in AI Studio's node-state projection ([runner](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/packages/execution-core/src/graph-runner.ts#L326), [Activity error mapping](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/packages/temporal/src/activities.ts#L22)). Its store also changes every still-running or waiting node back to `idle` when a terminal event arrives ([terminal settling](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/apps/ai-studio/src/stores/use-execution-store.ts#L262)). Copying either behavior would hide important operator information.

Our inspector should preserve the following as separate facts:

- **Logical step state** versus **Activity attempt state**, including retry number, retryable classification, next retry/backoff where available, timeout, heartbeat/last-progress time, and worker/task-queue identity where useful and safe.
- **Queue time, active execution time, durable wait time, and end-to-end time.** Do not present the difference between two UI event timestamps as exact billable/model execution duration. Use authoritative timestamps and identify their source.
- **Interrupted/cancel-requested/final disposition unknown** for nodes that had started or waited but have no node-terminal fact. `idle` implies that no work began and is therefore misleading after cancellation, failure, rollover, or incomplete projection. A run-terminal event does not prove that every external effect stopped or was compensated.
- A clear distinction between a final failed attempt and a later successful retry. Preserve the earlier failures in the timeline instead of overwriting the node with only its latest state.

Temporal history can supply facts not present in our product event stream, but it should be projected through the authorized run read model rather than making the browser a direct Temporal client. Define reconciliation and retention when Temporal history and the run projection disagree. This also gives the proposed React Flow spike a concrete test: an attempt that fails, waits in backoff, and then succeeds should produce one logical node with multiple inspectable attempts—not duplicate graph nodes or an apparently instant success.

### 6.4 Represent handled errors and incomplete topology explicitly

The reference has a useful but easy-to-miss distinction. Under `continue` or `errorRoute`, a node emits `node_failed`, its error becomes data for downstream nodes, and the overall graph can still complete. Separately, a selected output port with no connected target yields `execution_incomplete`; the Temporal adapter deliberately lets that Temporal Workflow Execution close as **Completed** ([outcome mapping](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/packages/temporal/src/workflow/run-workflow.ts#L123)).

This reinforces a broader UI model than one status badge: show **engine lifecycle**, **step error handling**, **graph completeness**, and **business outcome** independently. A run may be technically completed but partially degraded by a handled failure; completed with a rejected business result; or engine-completed but incomplete because a route had no destination. Link each warning to the node, attempt, error policy/route, and affected downstream steps. Avoid inventing a universal `degraded` run status if the underlying facts are clearer; provide filters for “failed but handled,” “incomplete,” and “requires attention.”

Workflow Builder's `incomplete` message also identifies the exact dead-end node and port. Our compiler should reject invalid publishable graphs where possible, but old runs, dynamic branches, migrations, and projection failures still need runtime diagnostics. Definition/publish validation errors, runtime execution failures, policy denials, and incomplete visualization projections should not all become the same red “failed” state. The Enterprise [Validation plugin](https://www.workflowbuilder.io/docs/plugins/validation/) offers a related authoring-time idea: combine missing-edge and broken-reference diagnostics with field errors. That is a future governed-authoring feature, not a reason to add visual editing to PL-05.

### 6.5 Preserve operator context in a live timeline and tolerate schema evolution

AI Studio's log has two small behaviors worth adopting: it auto-scrolls only while the viewer is already at the bottom, so new events do not continually yank someone away from an older error, and selecting a graph node highlights and scrolls to its event rows ([log behavior](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/apps/ai-studio/src/components/execution/log-panel.tsx#L191)). It also uses human node labels with an ID fallback and a keyboard-operable resize handle.

For our core timeline, add explicit **Follow latest** state, a “new events” affordance when paused above the tail, stable selection across updates/reconnects, and filtering by node occurrence, severity, approvals, errors, and event category. Deep-link the run and selected occurrence without placing payload data in the URL. Paginate/virtualize long histories while preserving accessible row semantics and search; do not require the browser to replay an unbounded event array before the latest error becomes visible.

There is also a forward-compatibility requirement the reference does not solve: its event rendering is an exhaustive closed union and its README says unknown node types lose their properties panel. Our versioned projection should preserve unknown event/node/artifact types and render a safe generic fallback with type and schema version rather than dropping facts or crashing the whole run. Test a new server with an old frontend and an old run with a newer frontend. Show “this part of the projection cannot be rendered” separately from workflow execution failure.

### 6.6 Embedding costs strengthen the case for direct React Flow

The earlier SDK constraints include singleton stores/registries. The second pass found additional import and styling boundaries: importing the SDK initializes the shared `i18next` registry, and its root entry imports aggregated CSS as a side effect ([side effects](https://www.workflowbuilder.io/docs/get-started/side-effects/), [SDK entry](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/packages/sdk/src/index.ts)). Its [theming contract](https://www.workflowbuilder.io/docs/get-started/theming/) relies on `.workflow-builder-root` variables, special handling for portals, bundled fonts/assets, and corresponding CSP allowances. AI Studio also manually coordinates the docked log and snackbar offsets.

These are solvable integration tasks, but they are editor-shell baggage for a read-only Backstage card/entity tab and can conflict with Backstage themes, microfrontend lifecycles, portals, and asset policy. A direct React Flow spike should verify that canvas-only rendering avoids these SDK-wide effects, lazy-load heavy optional result renderers, use Backstage/MUI theme tokens, and clean up observers/listeners on tab unmount. If the SDK is prototyped, test light/dark themes, Backstage modal/drawer portals, CSP/offline font loading, route transitions, and two Backstage plugin instances—not just the standalone demo.

### 6.7 Scope delta from this second pass

The strongest additions to the **core inspector contract** are:

1. Safe, bounded result previews backed by typed artifact metadata and separately authorized fetches.
2. Occurrence-scoped effective inputs/output provenance with explicit redaction and non-retention states.
3. Attempt/retry/timeout history, meaningful timing, and accurate interrupted-node states.
4. Independent handled-error, graph-completeness, engine, and business-outcome presentation.
5. Non-disruptive live-log following, filtering/deep links, bounded history, and generic fallbacks for newer schema versions.

Rich charts, Mermaid, PNG/SVG export, diagram-based authoring validation, and advanced visual result adaptation should remain explicit SD-16 or later decisions. None of these additions justifies adopting the reference backend, broadening into visual authoring, or reconsidering Temporal for PL-05.

## 7. Third-pass findings: execution correctness and delivery safeguards

This pass reviewed the implementation decision logs and Temporal replay harness in addition to the product/source paths covered above. The largest omissions are not visual widgets; they are correctness mechanisms behind a trustworthy inspector and approval flow.

### 7.1 Prefer a validated Temporal Update for decisions that need an authoritative answer

Our discovery generally describes approval and clarification delivery as **signals**. Workflow Builder instead uses a Temporal **Update** with a validator. The validator rejects malformed input, unknown nodes, duplicate resolutions, and nodes that are not waiting before the update is accepted; the workflow retains the resolved wait entry so a second verdict cannot replace the first. The wait is registered inside the workflow before `node_waiting` is announced, preventing a response triggered by that announcement from arriving too early. See the [durable-pause decision log](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/packages/temporal/src/workflow/durable-pause.decision-log.md), [validator](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/packages/temporal/src/workflow/verdict-validation.ts), and [handler](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/packages/temporal/src/workflow/run-workflow.ts#L58).

**Adopt the distinction, not the implementation wholesale.** A fire-and-forget signal is awkward when the caller must know “your decision was rejected because this wait expired or someone else resolved it.” Evaluate an Update for approvals, clarifications, reauthorization, and similar request/response interactions. Keep Backstage authentication, permission/policy evaluation, approver eligibility, payload validation, proposal digest checks, and idempotency at the trusted control-plane boundary; the Temporal validator should protect engine/wait invariants, not become the complete domain policy engine.

The implementation detail matters: throwing an ordinary domain error in an Update handler can fail and repeatedly retry the workflow task, whereas validator rejection happens before acceptance. Validate all expected refusal cases accordingly. Per-run handler/wait state belongs inside the workflow invocation, not a module/factory closure shared across runs.

An Update does **not** remove ambiguity. RPC timeout or disconnect still leaves the client unsure whether delivery occurred; Workflow Builder maps that to `delivery_timeout` ([client mapping](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/packages/temporal/src/client/resolve-node-result.ts)). Its duplicate refusal is also not the same as returning the original success for an idempotent retry. Our API should use the unique wait/attempt and idempotency identity defined in §3.4, reconcile reads after uncertain delivery, and distinguish accepted, applied, rejected, duplicate-of-same-request, conflicting-different-request, and unknown outcome. Continue using Signals where fire-and-forget event delivery is actually intended.

### 7.2 Test released Temporal histories, not only deterministic simulated runs

The repository contains real Temporal Event Histories from multiple released versions and replays every committed history against current workflow code. Its harness covers parallel waves, fatal failure, incomplete branches, cancellation, one parked decision, and two parked decisions. It also runs scenarios with workflow caching disabled to force replay from the first event and checks Activity/event side-effect counts. See the [replay harness documentation](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/packages/temporal/test/replay/README.md) and [checked-in histories](https://github.com/synergycodes/workflowbuilder/tree/c838420d61bdaa1e343b3ad46560b92b0beb29fa/packages/temporal/test/replay/histories).

**Our gap/refinement.** The proposed deterministic fixtures and byte-identical replay tests are valuable but do not by themselves prove that a new worker can resume a workflow recorded by an older deployed worker. Add a versioned Temporal-history corpus and `Worker.runReplayHistories` compatibility gate for every orchestration path that can remain in flight: loops, child workflows, retries/backoff, approval expiry/races, compensation, cancellation, `continueAsNew`, and migration/version branches. Keep recordings from each supported release; never regenerate an old baseline merely to make a compatibility failure pass.

Use synthetic, reviewed fixtures: Temporal histories include workflow inputs, Activity arguments/results, accepted decisions, configuration, and errors verbatim. A real production history is not automatically safe test data. Record the worker/build identity and assert both determinism and expected durable effects. Same-code replay and deterministic graph simulation are complementary, not substitutes for cross-version replay.

The decision log also warns that **green replay is not preserved meaning**: old worker code may replay a newer history without a determinism error yet close with different behavior. Define rollout direction and minimum compatible worker/version, not only “new code reads old histories.” Include semantic outcome assertions and upgrade/downgrade tests where deployment policy permits both directions. Retain old histories for as long as corresponding runs can remain active.

### 7.3 Resolve data references fail-closed and validate their graph/schema context

Workflow Builder's variable picker derives suggestions from upstream node output schemas, and its runtime template resolver deliberately throws a permanent `template_unresolved` or `template_malformed` error rather than silently inserting an empty value into an LLM prompt. Missing values require an explicit optional/default modifier; `null`, `0`, and `''` remain real values. See the [variable-picker guide](https://www.workflowbuilder.io/docs/guides/use-variable-picker/) and [resolver](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/packages/execution-core/src/templates/resolve-template.ts).

This is a useful contract for our typed workflows as well as any future restricted visual authoring: unresolved references, malformed expressions, incompatible types, and values absent on a selected branch should produce inspectable configuration/data-contract failures, not accidental empty prompts or blind Activity retries. Make fallback semantics explicit and include the failing reference, producer/consumer occurrence, schema/revision, and sanitized resolution path in run diagnostics.

Do not treat a picker or TypeScript generic as proof of runtime correctness. AI Studio's own README documents a stale suggestion after a node's structured output schema changes. Its variable strategy also has branch/type approximations, including substring-based error-handle classification and silently collapsed conflicting types ([strategy log](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/packages/sdk/src/features/variables/variables-referencing-strategy.decision-log.md)). Our compiler/read model should recompute or validate references against the executed graph and exact registered schemas, model branch-dependent optionality and joins, and reject conflicting declarations rather than inheriting those shortcuts. The inspector should distinguish “value legitimately absent with declared fallback” from “reference broken” and “value not retained.”

### 7.4 Make run-status transitions monotonic at the persistence boundary

Workflow Builder protects the run row with a conditional SQL update: terminal statuses cannot be overwritten, and non-terminal `running`/`waiting` writes cannot replace `cancelling`. This prevents late Activities or cancellation cleanup from rewriting an already-terminal outcome. Retried terminal writes become no-ops ([database guard](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/apps/execution-worker/src/database.ts#L52)). Its [cancellation decision log](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/packages/temporal/src/workflow/cancellation-handling.decision-log.md) explains the failure mode that motivated this guard.

Our RunStore should encode an explicit legal-transition/version policy in the atomic write, not rely on event arrival order or a frontend reducer. Protect terminal outcome, timestamps, error, and resolution provenance together; define which terminal fact wins a failure/cancellation race and preserve both facts when both matter. Apply equivalent rules after `continueAsNew` and during reconciliation so an old physical execution cannot overwrite the current logical run.

A zero-row conditional update must not silently disappear operationally. Return a conflict/already-terminal/stale-transition result and feed reconciliation or structured diagnostics as appropriate. Test delayed `running`, delayed node completion, failure-versus-cancel races, duplicate terminal writes, out-of-order worker events, and a cancelled run whose Activity later reports an external side effect. The inspector should show the authoritative transition and any unreconciled late fact rather than pretending the race never happened.

### 7.5 Keep the generic engine port, but restore governed validation before dispatch

Workflow Builder deliberately made its reference backend vocabulary-free: it validates only the structural graph shape and passes node configuration through to the worker, where unknown node types and malformed known-node configuration fail at runtime. Its [generic-core decision log](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/packages/execution-core/generic-execution-core.decision-log.md) explicitly accepts the cost of a wasted Temporal start and poorer error timing.

That is a useful separation of **generic orchestration mechanism** from **product node vocabulary**, but the reference's validation placement is not suitable for our governed platform. Compile-time TypeScript safety does not cover API payloads, old revisions, separately deployed workers, or dynamically registered capabilities. Before dispatch, resolve the immutable revision and validate its graph, node schemas, registered executor/capability availability, version compatibility, and caller-specific preflight policy. Return a synchronous, typed configuration/availability error rather than starting work guaranteed to fail.

Preserve the clean boundary by injecting a registry/validator at the trusted execution or control-plane seam, not by teaching the generic graph interpreter about every capability. The worker must still validate its own inputs because dispatch validation and execution can race with registry or deployment changes. Surface which check failed, at which revision and node, and whether the run started at all. This complements the fail-closed reference handling in §7.3 and avoids both extremes: product-specific coupling throughout the engine or accepting opaque JSON until an expensive runtime failure.

### 7.6 Optional future developer experience: version-pinned offline docs/API MCP

A previously unreviewed package, `@workflowbuilder/mcp`, bundles documentation and generated public API signatures into a local, read-only MCP server. It offers document and symbol search, makes no network calls, records the documented package versions, validates corpus format, and checks package/build consistency ([AI-assistant docs](https://www.workflowbuilder.io/docs/get-started/ai-assistants/), [MCP implementation notes](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/packages/mcp-server/README.md)).

This is not a PL-05 feature and does not argue for visual authoring. It is a relevant **developer-experience pattern** for our typed Workflow SDK: coding assistants could query the exact installed workflow/capability contracts instead of inventing fluent methods or tool schemas. If pursued, bind the corpus to the installed platform/capability-pack versions, keep generated API data and docs reproducible, and expose only reviewed public contracts. Do not confuse this offline documentation server with granting an agent runtime MCP tools, tenant data, or execution authority; it needs no such access.

## 8. Fourth-pass findings: scalability, contracts, and implementation discipline

This broader pass reviewed the remaining execution/decision logs, Temporal package guidance, UI-extension architecture, and hardening utilities. These are mostly reusable engineering ideas; the reference's known limitations are included where they prevent us from copying a subtle failure.

### 8.1 Pass dependency-minimal inputs to Activities and budget history structurally

Workflow Builder gives every node the outputs of **all** previously completed nodes, not just its declared dependencies. Its own [history-budget analysis](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/packages/temporal/README.md#payload-size-and-the-history-budget) shows that a linear chain of N nodes with S-byte outputs writes roughly **N(N−1)S/2 bytes merely as repeated Activity arguments**, before Activity results and UI events are counted. Wide fan-out also repeats the snapshot in one Workflow Task completion. Oversized Activity input can fail the Workflow Task repeatedly; changing executor code cannot shrink input reconstructed from existing history.

Our claim-check proposal addresses large individual values, but the architectural rule should be stronger: **do not broadcast the accumulated run state to every step**. Compile explicit data dependencies and pass only sanitized, bounded inputs required by that occurrence. Keep canonical shared state and bulky outputs behind artifact/context references, and load authorized slices inside Activities. A small reference per upstream value still grows if copied indiscriminately, so dependency minimization and claim-check solve different problems.

Add representative history-size tests, not only event-count tests: deep chains, wide fan-out after a deep prefix, loops, large model/tool outputs, approvals with edits, and `continueAsNew`. Set pre-dispatch/per-occurrence byte budgets and expose history bytes/event count as operational telemetry with actionable thresholds. Record the rollover cursor and minimal continuation state before limits become an unrecoverable stuck run. The inspector should link to artifacts rather than rehydrate every historical output by default.

### 8.2 A cursor requires ordered visibility, not just ordered sequence numbers

The reference assigns sequence numbers synchronously inside the deterministic workflow, then **serializes event persistence** so a lower sequence cannot commit after a higher one has advanced the SSE cursor. Its emitter also prevents one rejected write from poisoning the chain of later writes while still returning that failure to the caller ([sequenced emitter](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/packages/temporal/src/workflow/sequenced-event-emitter.ts) and [tests](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/packages/temporal/src/workflow/sequenced-event-emitter.test.ts)). This separation of **assignment order**, **commit/visibility order**, and **notification order** was missing from our event-protocol discussion.

For our RunStore, prefer atomically persisting the event and its stream/outbox record with deterministic IDs and ordered visibility. Define behavior across producer Activities, multiple workers, logical-run rollover, and retries; a single in-workflow promise chain is insufficient for every event source. Do not use `MAX(sequence)+1` as a distributed ordering mechanism. Test a delayed transaction for event N while N+1 is ready, duplicate inserts, notification before/after commit, failed persistence followed by later events, and concurrent physical runs.

The reference treats sequence gaps as harmless. Our inspector should not silently interpret a gap as “nothing happened” unless the protocol records that the number was intentionally abandoned. Either allocate/persist so committed sequences are contiguous per cursor scope, or persist gap/abandonment facts and distinguish them from data loss. Sequence numbers establish deterministic replay order, not actual wall-clock ordering or distributed causality; retain timestamps and parent/cause occurrence IDs separately.

### 8.3 Validate complete Activity profiles at boot and make their scope explicit

Workflow Builder uses separate node and database Activity defaults, requires whole per-node profiles rather than partial overrides, validates duration/retry bounds and unknown keys, freezes the validated map, and checks it during worker setup. A partial override could otherwise drop Temporal's retry cap and inherit unlimited retries; some malformed wire values can similarly turn into “unset” or zero. The worker and sandbox must receive the same constant because validating only the worker-side map does not put it into the workflow bundle ([profile rules](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/packages/temporal/activity-profiles.md), [validation](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/packages/temporal/src/workflow/profile-validation.ts)).

Adopt the general pattern for model calls, capability calls, event writes, policy checks, and external operations: explicit reviewed defaults, finite retry limits, timeout classes, validated duration/attempt bounds, immutable configuration, and boot-failing validation before the first run. Include `scheduleToClose`, `scheduleToStart`, `startToClose`, heartbeat, and retry/backoff/non-retryable semantics where applicable; `startToClose` alone does not bound queueing or total retry time. Long Activities need heartbeats and cooperative cancellation—Workflow Builder explicitly notes that without them a dead worker is noticed only at `startToClose` and an executor can continue causing side effects after the run is cancelled ([cancellation limits](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/packages/temporal/README.md#cancellation-and-worker-crashes)).

Add deployment tests proving that the exact profile map reaches both worker setup and the sandbox, and warn/fail on profiles without corresponding executors according to our worker-topology rules. Do not copy its fixed numeric defaults; derive them from each operation's latency/cost/idempotency class.

A small related operator feature is worth retaining: the adapter writes a normalized, byte-bounded node label into Temporal's Activity **Summary**, making native Event History readable instead of a column of identical `executeNode` calls ([history labels](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/packages/temporal/event-history-labels.md)). Use stable occurrence IDs plus safe display labels in summaries/links, sanitize user-authored text, and enforce the actual serialized metadata limit rather than copying its raw-string 300-byte approximation.

### 8.4 Preserve actionable errors across adapter and serialization boundaries

The reference distinguishes permanent from transient failures, maps permanent failures to non-retryable `ApplicationFailure`, and carries a **versioned plain-data error envelope** containing code and attempt. It classifies by shape rather than relying only on `instanceof`, because bundled modules can contain different class identities. Its cause-chain reader finds the deepest useful message behind generic Temporal wrappers and is explicitly depth-bounded so a cyclic cause chain cannot hang deterministic workflow code ([errors](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/packages/execution-core/src/errors.ts), [Activity mapping](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/packages/temporal/src/activities.ts#L31)).

Our error contract should likewise preserve a sanitized root message, stable `ErrorCode`, retryability/classification, occurrence and attempt, safe details/artifact references, and cause provenance across executor → Activity → Temporal → RunStore → SSE → UI. Version every serialized envelope and use bounded traversal for causes, nested details, and unknown shapes. Test duplicate package copies and plain serialized failures rather than assuming class identity survives.

Do not copy the reference's broad “unclassified means retry” default for governed side effects. Require conservative classification by capability/error domain, with permanent configuration, validation, authorization, and deterministic data errors refusing pointless retries. Keep stacks, provider responses, secrets, and raw causes out of client events; failure converters and payload codecs cover different fields, as the reference's own [secrets guidance](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/packages/temporal/README.md#secrets) notes. Full diagnostics belong in separately authorized redacted telemetry/artifacts.

### 8.5 Validate decision semantics and failure-policy combinations, not just graph shape

Two reference decisions expose important routing invariants:

- When no condition matches, the executor now fails with `no_branch_matched`; it previously chose the first branch silently, making a configuration bug indistinguishable from a legitimate route in the audit log ([no-match decision](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/packages/execution-core/decision-no-match.decision-log.md)).
- A human decision may not use `errorPolicy: 'continue'`: an absorbed failure has no selected port, which activates every ordinary outgoing edge and can run both approval and rejection paths. The reference added a publish/execute rule, but its decision log notes that other port-routing nodes remain exposed ([decision contract, rule 25 and known gaps](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/apps/backend/decision-request.decision-log.md)).

For our compiler and runtime, define an explicit **no-match outcome** (permanent error or a declared default/otherwise branch), and record whether a route came from a predicate match or that default. Never treat array position or an empty condition list as an implicit default. Include evaluated route/reason and sanitized condition diagnostics in the run.

More generally, build a compatibility matrix for node semantics, output ports, join behavior, and failure policies. A `continue` policy on any exclusive router must define an explicit failure route/outcome or be rejected; “no port” must never mean fan-out for an exclusive choice. Validate mutually exclusive actions, unique ports, required edges or deliberate terminal outcomes, and unreachable/default paths before dispatch. Test failure before a verdict, failure while persisting a verdict, missing executor, no match, explicit default, error route, and downstream join behavior. This prevents an error-handling convenience from becoming unauthorized or contradictory execution.

### 8.6 Version snapshot parsers independently from admission rules

Workflow Builder validates on publish and execute but not on every draft save, allowing incomplete work to autosave while using one stricter admission path before execution. It also refuses declared features that are not implemented—for example, approval deadlines—rather than accepting configuration that pretends a timer exists. See the [decision-request log](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/apps/backend/decision-request.decision-log.md).

These are useful distinctions for us: **draft validity**, **publish/admission validity**, **runtime safety**, and **historical readability** are different contracts. Do not advertise deadlines, compensation, policy effects, retry behavior, or visualization features until the execution path actually honors them. Keep draft convenience separate from the strict compiler/preflight gate for immutable revisions.

Its known gaps also provide a warning: re-parsing an old parked run with today's tightened schema can make it undecidable after deployment. Old node IDs may be non-unique and edge endpoints dangling because the structural schema did not check them. Our revisioned read path must therefore retain compatible parsers/projections and explicit migrations rather than applying every new validation rule retroactively. Validate unique stable IDs, edge endpoints, schema versions, and supported constructs before new runs; when reading old runs, distinguish legacy facts from new invariant violations and never block a valid historical approval solely because a later admission rule changed. Add deploy tests using old parked snapshots alongside old Temporal histories.

### 8.7 Harden all loose JSON/schema boundaries against prototype paths and resource exhaustion

The backend explicitly rejects an own `__proto__` key anywhere in snapshots before Zod parses them. `JSON.parse` creates that as an ordinary key, and loose-object copying can mutate the output prototype, allowing unvalidated inherited data to appear as a real decision request. Its traversal is iterative and cycle-safe rather than recursively overflowing on attacker-controlled depth ([guard](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/apps/backend/src/domain/schema/own-proto-key.ts), [decision rationale](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/apps/backend/decision-request.decision-log.md)).

Apply the same review to workflow revisions, variable/output maps, approval edits, capability arguments, artifact metadata, event payloads, and visualization projections. Reject dangerous own keys and use own-property lookups (`Object.hasOwn`) for registries keyed by external strings; the Temporal profile resolver also guards a node type named `constructor`. Prefer null-prototype maps or `Map` where appropriate, avoid merging untrusted objects into defaults, and test `__proto__`, `prototype`, and `constructor` at multiple depths.

Combine key rejection with request/body size, depth, array/node/edge count, string length, and processing-time limits. Schema validation alone is neither prototype-safety nor a resource bound. Preserve raw versus parsed data deliberately: defaults should not silently appear in the stored executed revision, and a read-side parser must not introduce fields that were never approved.

### 8.8 Make Temporal sandbox and dependency boundaries testable package contracts

Workflow Builder exposes a dedicated `/workflow` entry point containing only sandbox-safe code; the worker and client entry points carry Node/native dependencies. It also warns that all Temporal packages must resolve to one version because duplicate Activity package copies can lose the module-scoped activity context ([package guidance](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/packages/temporal/README.md#worker), [entry points](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/packages/temporal/README.md#entry-points)).

Our planned headless control plane and separate workers should use equally explicit boundaries: deterministic workflow modules must not import Node I/O, configuration, secret resolvers, database clients, or provider SDKs; Backstage HTTP packages should not pull in the worker's native dependency tree. Add bundle/import tests, package-dependency rules, Temporal SDK version/deduplication checks, and a boot smoke test that executes `activityInfo()` in the real worker bundle. This is both a deployment-safety and supply-chain/startup-size improvement, not merely package organization.

### 8.9 Isolate live subscriptions and extension state to the smallest frontend scope

The newer UI-extension design creates its registry per mounted Root and exposes it through `useSyncExternalStore`, so only the host for a changed area re-renders. Auto-save/language subscriptions live in a null-rendering leaf rather than re-rendering the entire editor layout. This is a better lesson than the older global registries: keep external-store snapshots consistent and isolate high-frequency subscriptions ([UI-extension decision log](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/packages/sdk/src/features/ui-extensions/ui-extensions.decision-log.md)).

Apply that to the inspector's store and React Flow adapter. Select primitive occurrence status rather than subscribing every node to the full event array; memoize static topology separately from live overlays; update only changed nodes/edges; keep token/log streaming out of the DAG store; and place filters, selections, and panel-local state below the run-page root. Measure with representative graphs and high-rate events before assuming virtualization helps. A text timeline may need windowing, but preserve keyboard navigation, find-in-page alternatives, accessible selection, and stable occurrence keys.

The UI decision log also supplies a useful guardrail for future authoring and any editable approval form: a failed initial load must not look like an empty document that can subsequently be saved over the real one, and read-only checks belong at the mutation/action boundary as well as on buttons. For our inspector, distinguish loading/error/empty/not-found/forbidden projections and disable all artifact/run mutations until the authorized resource has loaded. Recheck permission and run/wait identity at submission, since state can change while a dialog is open.

### 8.10 Keep canonical validation independent from presentation, including custom semantics

Workflow Builder separates JSON Schema validation from UI visibility/disablement, so hidden fields are still validated and the same rules can run outside the form. Its later amendments are equally instructive: whitespace handling, whole-value variable references, and custom date types mean its actual validator no longer matches a stock JSON Schema validator ([form-validation log](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/packages/sdk/src/features/json-form/form-validation.decision-log.md)).

For launch forms, clarifications, and approvals, define one canonical server-side validation contract and make the frontend a projection of it. Visibility controls presentation, not authorization or whether an invariant applies; hidden/read-only values still require server checks. If custom keywords, reference expressions, nullable/blank normalization, or cross-field rules differ from standard JSON Schema, version and share that semantic validator rather than claiming “the same schema” guarantees the same verdict. Return stable machine-readable domain codes and field paths, and test browser/server parity with hidden fields, disabled controls, optional references, and schema `$ref`/composition cases.

## 9. Fifth-pass findings: lifecycle APIs, tenancy, and production verification

This pass reviewed the remaining HTTP lifecycle, authentication/tenancy, integration, connection, and end-to-end testing material. The run-inspector implications extend beyond the detail page: users also need a correct dispatch path and a stable, tenant-safe way to find runs.

### 9.1 Treat workflow dispatch as an uncertain, reconcilable operation

The reference inserts a `pending` run before calling Temporal. If submit throws, it tries to mark the run `failed`; if a worker update wins first, it infers that Temporal accepted the run and returns success. Its own comment acknowledges the remaining race: the failure write can land first and the accepted workflow can continue under a row marked failed ([execute route](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/apps/backend/src/routes/workflows.ts#L218)).

Our start API must not equate **client confirmation failure** with **engine rejection**. Use a deterministic workflow ID/idempotency key and a dispatch state machine such as `accepted_locally → dispatching → dispatch_confirmed | dispatch_outcome_unknown → running`, with a durable claim/reconciliation record. On timeout, connection loss, or ambiguous server error, query/reconcile by deterministic ID before returning a terminal failure. A caller retry should find the same run, not start another paid execution.

Define who may retry dispatch, how long an unknown state remains actionable, and how cancellation behaves while dispatch is uncertain. Reconcile both directions: a Temporal run with no confirmed SQL projection and a SQL run with no Temporal execution. Never mark `failed` merely because the HTTP/RPC response was lost. The inspector should show “start outcome being confirmed” separately from a genuine execution failure, and reconciliation must preserve the monotonic rules in §7.4.

### 9.2 Build run discovery around stable, scoped keyset cursors

Workflow Builder provides a run-list endpoint with summary-only items, status/workflow filters, a bounded page size, `limit + 1` next-page detection, and a keyset cursor on `(createdAt milliseconds, id)`. Truncating both sides avoids skipping rows that share the client's millisecond timestamp, and the tie-breaker makes ordering total ([query implementation](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/apps/backend/src/routes/list-executions-query.ts)).

Adopt the useful core pattern for a Backstage run list: small summary DTOs without snapshots, prompts, or outputs; deterministic sort plus unique tie-breaker; bounded pages; and keyset pagination rather than offset scans. Back the predicate/order with an appropriate index using immutable UTC expressions or fixed-precision timestamps. Document that newer insertions may require restarting from page one and that keyset pagination is not a point-in-time snapshot.

The reference also explicitly notes that **a cursor minted under one filter remains valid under another**. We should reject that reuse. Bind the opaque cursor to tenant/resource scope, normalized filter/sort semantics, cursor version, and optionally an authorization epoch; reauthorize every page and never let a cursor supply the tenant predicate. Return a typed `cursor_scope_mismatch` or require a fresh query rather than skipping/leaking across views. Test equal timestamps, late commits with older timestamps, changing filters mid-walk, deleted/expired runs, and cross-tenant cursor replay.

### 9.3 Model human interactions as versioned declarations with typed lifecycle stages

Workflow Builder attaches a versioned `decisionRequest` as data that any node type can carry, rather than creating a backend-specific node kind. Business action names/labels are open vocabulary; engine effects are a closed set. It distinguishes `DecisionRequest` (what is asked), `SubmittedDecision` (unchecked caller input), and `Decision` (validated, recorded outcome). Proposal-source resolution is centralized so pending-task and execution paths use the same rule ([request types](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/packages/types/src/workflow-execution/decision-request.ts), [decision design](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/apps/backend/decision-request.decision-log.md), [source resolver](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/apps/backend/src/domain/decision/proposal-source.ts)).

This is a strong fit for our approvals, clarifications, reauthorization, and steering requests: use a versioned declarative envelope with typed action/effect, schema, proposal/artifact references, expiry, and authorization/policy metadata. Adding a product-specific interaction should not require teaching the generic graph interpreter a new node class. The compiler can still restrict which capabilities and effects are approved.

Preserve type boundaries between authored request, raw submission, validated domain decision, engine resolution, and audited fact. Do not pass one loosely typed `decision` object through all five roles. Resolve source/target and permitted actions through one canonical service, stamp verified actor/effect at the trusted route rather than accepting them from the browser, and avoid duplicating route labels/ports in both the request and completion. The reference's editable-proposal limitations and unverified actor remain reasons not to copy its concrete payload semantics (§3.4).

### 9.4 Test real production slices with a deterministic model and hermetic configuration

The Playwright suite runs the production-built frontend, backend, and worker against real PostgreSQL and a real Temporal dev server; only the LLM is fake. The fake implements the provider's HTTP shape, deterministic structured output from JSON Schema, request recording, and controllable delays. Tests cover approve/reject/escalate, reload while waiting, reset/rerun, stop, and editing a gate. Each test uses a unique marker, isolated run state, state-based waits rather than sleeps, and backend polling where the row legitimately lags the UI ([E2E guide](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/apps/e2e/README.md)).

For our platform, add business-journey tests over the actual Backstage API/plugin and worker bundle, not only unit components or an in-memory executor. Cover launch → DAG/timeline → approval → artifact, rejection as business outcome, retry recovery, reload/reconnect, cancellation with late effects, and clarification/reauthorization. Use accessible user-facing locators, unique correlation markers, deterministic provider/tool fakes, and assertions against both UI and authoritative persisted/Temporal state.

The suite also strips inherited provider/Temporal/environment variables and injects only test configuration, uses a separate database and ports, and captures per-process logs/traces. That prevents a developer's real credentials or services from turning a test into a live side effect. Adopt the same hermetic environment allowlist, isolated tenant/database, explicit cleanup, and failure artifacts. Add tests for the *shipped* packages (`publint`/types/export checks) and a scheduled latest-Temporal-SDK compatibility job; Workflow Builder uses both to catch publication and upstream drift outside the lockfile-tested path ([Temporal testing matrix](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/packages/temporal/TESTING.md)).

### 9.5 Make unsafe modes explicit and do not disguise identity outages as anonymity

The reference requires an explicit `WB_AUTH_PORT=allow-all` to construct its permissive auth adapter and defaults local servers/database/Temporal ports to loopback. It deliberately avoids `NODE_ENV` heuristics that could silently expose an open service after misconfiguration ([auth-port log](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/apps/backend/auth-port.decision-log.md), [loopback-binding log](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/apps/backend/local-dev-binding.decision-log.md)).

Retain this secure-boot discipline in every local/demo path: loopback by default, no wildcard network exposure or default shared credentials, and an unmistakable opt-in plus loud warning for mocks/permissive auth. Production must fail startup if the real identity, permission, tenant, or required secret adapter is absent. Test the default configuration, not just a fully specified test configuration.

Its auth design also distinguishes malformed/expired tokens (unauthenticated) from JWKS/network/operational failures (service degradation), rather than catching every identity error as anonymous. Adopt that distinction for Backstage identity and downstream policy calls: do not turn an IdP or permission-service outage into a misleading 401/403 storm or, worse, a fallback identity. Use a centralized deny/throw assertion so handlers cannot forget to return a denial response, and test missing resources versus foreign resources to avoid existence disclosure.

### 9.6 Verify tenant isolation at every seam; propagation is not isolation

The tenancy design separates request identity propagation from resource authorization and database RLS. It explicitly states that carrying `tenantId` onto runs/events does not isolate tenants, and it documents a verification matrix where some seams are tested, worker inheritance is only a paper contract, and RLS is not shipped ([tenancy decision log](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/apps/backend/tenant-context-port.decision-log.md)).

Our platform should adopt the **seam-by-seam evidence matrix**, not the reference's optional/no-op defaults. Cover ingress/run creation, snapshot reads, list filters, event insertion, SSE reconnect and live subscription, artifact fetch, approval/cancel operations, child runs, background reconciliation, and every physical run after rollover. For each, identify the enforced tenant predicate, authorization check, database backstop, and automated cross-tenant test. Mark documentation-only behavior as unverified rather than implying coverage.

Do not inherit the reference's globally visible `tenant_id IS NULL` compatibility behavior. Production tenant IDs should be non-null and derived from verified context; migrations need explicit backfill/quarantine before enabling strict constraints. Consider RLS/defense-in-depth where the store supports it, but continue authorizing in Backstage and filtering every list/query. A tenant-scoped opaque ID or event payload is a locator/data field, never an authorization grant.

### 9.7 Verify Temporal connection security through both SDK transports

The connection package centralizes address, namespace, TLS inference, certificates, API-key, and contradictory-option validation for client and worker, then tests real TLS handshakes through a proxy. Its matrix covers a private CA, mutual TLS, untrusted server CA, wrong client certificate, API key inside TLS, non-default namespace, and plaintext/TLS mismatch ([connection guide](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/packages/temporal-connection/README.md)).

Use one validated connection contract for our Backstage client and worker, sourced through Backstage configuration rather than ad hoc environment reads. Fail boot on contradictory/incomplete TLS or namespace settings, close failed connection attempts, and never silently downgrade TLS to reach a cluster. Exercise both SDK transports because success in the TypeScript client does not prove the worker's native transport accepts the same options.

Keep certificate/key material out of logs and workflow payloads, test rotation and expiry operationally, and record only safe connection metadata in diagnostics. This complements the boot probes already proposed: configuration parsing proves validity; the handshake/integration suite proves that client and worker can actually use it.

### 9.8 Budget nested retries and parallel work multiplicatively, not by graph nodes

The AI-loop decision log calculates its worst case as **four model steps × two Activity attempts = eight generations**, and notes that the step cap does not cap the number of tool calls because one model step can request several searches in parallel. Its SDK retries are disabled so Temporal owns retry policy ([AI-loop decision log](https://github.com/synergycodes/workflowbuilder/blob/c838420d61bdaa1e343b3ad46560b92b0beb29fa/apps/execution-worker/src/activities/ai-agent-tool-loop-activity.decision-log.md)).

Our single-turn orchestration improves governance, but budgets still need to account for nested loops, Activity attempts, provider retries/failover, parallel tool calls, child workflows, compensating actions, and resumed runs. Count actual operations/tokens/cost against the logical run and reserve before dispatch; do not reset a budget on an Activity attempt or `continueAsNew`. Put independent caps on model turns, tool invocations, fan-out width, concurrent calls, total attempts, elapsed time, and monetary/token usage.

Avoid multiplying retries at several layers without a declared ceiling. Make one layer own each retry class and include worst-case retry/failover cost in admission estimates. Emit usage for zero-cost, unknown-cost, failed, duplicate, and late-completing operations so the inspector and FinOps ledger do not pretend every call succeeded or was measured. This is an important addition to graph-level loop bounds: a graph with three visible nodes can still hide substantial model/tool expenditure inside each occurrence.

## Sources

- Workflow Builder: [overview](https://www.workflowbuilder.io/docs/overview/), [architecture](https://www.workflowbuilder.io/docs/overview/architecture/), [Temporal guide](https://www.workflowbuilder.io/docs/guides/use-with-temporal/), [reference-stack page](https://www.workflowbuilder.io/reference-stack), [plugin overview](https://www.workflowbuilder.io/docs/plugins/), [variable picker](https://www.workflowbuilder.io/docs/guides/use-variable-picker/), [AI assistants](https://www.workflowbuilder.io/docs/get-started/ai-assistants/), [side effects](https://www.workflowbuilder.io/docs/get-started/side-effects/), and [pinned source tree](https://github.com/synergycodes/workflowbuilder/tree/c838420d61bdaa1e343b3ad46560b92b0beb29fa).
- Platform: [release-scope map](../requirements/RELEASE-SCOPE.md), [workflow authoring](../discovery/01-workflow-authoring-sdk.md), [durable execution](../discovery/02-durable-execution-engine.md), [Backstage control plane](../discovery/06-backstage-control-plane.md), and [security/observability](../discovery/07-nfrs-security-observability.md).
