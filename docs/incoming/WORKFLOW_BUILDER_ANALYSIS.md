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

## Sources

- Workflow Builder: [overview](https://www.workflowbuilder.io/docs/overview/), [architecture](https://www.workflowbuilder.io/docs/overview/architecture/), [Temporal guide](https://www.workflowbuilder.io/docs/guides/use-with-temporal/), [reference-stack page](https://www.workflowbuilder.io/reference-stack), [plugin overview](https://www.workflowbuilder.io/docs/plugins/), and [pinned source tree](https://github.com/synergycodes/workflowbuilder/tree/c838420d61bdaa1e343b3ad46560b92b0beb29fa).
- Platform: [release-scope map](../requirements/RELEASE-SCOPE.md), [workflow authoring](../discovery/01-workflow-authoring-sdk.md), [durable execution](../discovery/02-durable-execution-engine.md), [Backstage control plane](../discovery/06-backstage-control-plane.md), and [security/observability](../discovery/07-nfrs-security-observability.md).
