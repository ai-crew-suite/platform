# RFC-200: Control-Plane and Worker Topology

- **Status:** Draft
- **RFC ID:** `RFC-200`
- **Originating Subsystem:** 02 Durable Execution Engine (BD-04 lists 02 as its expected first pass)
- **Impacted Subsystems:** 01 Workflow Authoring SDK, 02 Durable Execution Engine, 06 Backstage Control Plane, 07 NFRs/Security/Observability. 04 (capability adapters on workers) and 05 (store bindings on workers) consume the worker composition contract but don't define it.
- **Related Candidates:** BD-04 (resolves). CF-01 (proposes the architectural reconciliation; the launch choice stays with SD-02). SD-02 (provides the options and a recommendation for the PO; doesn't decide it). Answers RFC-002 Q15 (revision pinning per attempt). Consumes CD-03, CD-04, CD-05, CD-07, CD-08, CD-09, CD-13, CD-14, CD-15 and ADR-001 (single-organization tenancy and administrative boundaries). Coordinates with BD-05 (identity crossing the boundary), BD-02 (stores and run state), BD-06 (event transport), SD-10 (local task queues), SD-11 (sandbox fleet), SD-19 (stable surface), SD-21 (product rollout governance).
- **Related Capability Map IDs:** `3.1.PL-01` (`.compile` output split only), `3.2.PL-01`, `3.2.PL-13`, `3.2.PL-16`, `3.2.UR-01` (worker-topology half only), `3.6.PL-01`, `3.6.PL-09.1`, `3.7.PL-11`
- **Dependent REQ IDs:** `TBD`
- **Target ADR(s):** `TBD`

## 1. Problem Statement & Constraints

### 1.1 Why decide this now

Discovery describes two incompatible deployments of the same platform (**CF-01**):

- **Embedded worker supported:** The Temporal worker runs inside the Backstage backend for local development and low-volume deployments, and reads live step handlers from the in-memory registry (02 §Temporal Worker Deployment Topologies; 06 §Control-Plane Isolation & Worker Mode Configuration; 01 §Three-Tier Monorepo Package Split).
- **Never embedded:** The worker is a standalone service, "never embedded inside the Backstage HTTP backend process" (02 §Standalone Temporal Worker Microservice; 06 §Headless Control-Plane vs. Worker Pod Separation).

SD-02 asks the PO which of these ships. That answer alone doesn't settle the architecture. Whichever mode ships, several contracts must be defined before passes 02 and 06 can write stable requirements:

1. **What crosses the process boundary.** `.compile()` produces `graphIR` (data) and `handlers` (live closures) (01 §`.compile()`; 02 §Blueprint Split). The control plane needs schemas and IR for validation and the UI. Workers need handler code. Discovery doesn't say how each process obtains its half, or how the two halves are kept consistent.
2. **Which code version runs a run.** RFC-002 §2.1 moves all author code into Activities and requires that **all attempts of one Activity execute the same pinned handler revision** (RFC-002 Q15). Discovery proposes two mechanisms: Worker Versioning / Build-ID routing (02 §Worker-Fleet Deployment Lifecycle) and version-suffixed task queues (02 §Headless Worker Deployment Topology). It chooses neither.
3. **How worker context is built without Backstage DI.** Dedicated workers can't use `coreServices` (02 §Out-of-Process Activity Context Hydration). Discovery also proposes worker-to-control-plane callbacks for permissions and profile lookup (06 §Internal Backstage Policy Evaluation Bridge for Remote Workers; 06 §Ingress Principal Extraction & Internal Identity Resolution Endpoint).
4. **How capacity, drain, and fleet health work per topology** (`3.2.PL-13`, `3.2.PL-16`, `3.6.PL-09.1`, `3.7.PL-11`).

These choices change deployment artifacts, scaling signals, failure blast radius, and the upgrade story required by CD-15. They are expensive to reverse after passes 02 and 06 build on them.

### 1.2 Contradictions and gaps in discovery

| # | Contradiction or gap | Where |
| :-- | :-- | :-- |
| T1 | Embedded worker for dev/low volume vs. "never embedded" | 02 §Temporal Worker Deployment Topologies; 06 §Control-Plane Isolation vs. 02 §Standalone Temporal Worker Microservice; 06 §Headless Control-Plane vs. Worker Pod Separation |
| T2 | SD-02 describes "embedded mode for Temporal" as a bundled single-process Temporal *server* backed by SQLite. CF-01 and discovery describe an embedded *worker* against an external Temporal service. These are different decisions. | RELEASE-SCOPE §5 SD-02 vs. §6 CF-01 |
| T3 | Embedded mode reads "live `WorkflowBuilder` step handlers directly from the in-memory registry". Dedicated mode imports a shared definition package. These are two code paths with different failure behavior. | 02 §Temporal Worker Deployment Topologies (§1 vs. §3) |
| T4 | Backstage pods "register only workflow metadata and input/output schemas" via `agentWorkflowExtensionPointRef`. But the extension point's proposed signature takes a full `WorkflowBuilder`, and importing a workflow module also imports its handlers and their dependencies. That breaks "never import the worker bundle into the Backstage server bundle." | 06 §Control-Plane Isolation; 06 §Canonical Plugin & Module Topology vs. 02 §Standalone Temporal Worker Microservice (Decouple Backend Client) |
| T5 | Build-ID Worker Versioning vs. `-v{version}` task-queue suffixes for rollout isolation | 02 §Worker-Fleet Deployment Lifecycle (P16) vs. 02 §Headless Worker Deployment Topology |
| T6 | Workers have "zero inbound ports", but they also need `/healthz` for liveness eviction and metrics scraping | 02 §Temporal Worker Deployment Topologies; 07 §Outbound-Only Worker Perimeter Isolation vs. 01 §`ctx.health.flagLivenessFailure` |
| T7 | `flagLivenessFailure()` recycles the hosting container. In embedded mode, that container is the Backstage backend. | 01 §`ctx.health.flagLivenessFailure`; 02 §Preventing Poison-Pill Pod Eviction Storms |
| T8 | A process-local event broker drops events when the worker and the SSE subscriber are in different processes | 06 §Real-Time SSE Event Broker (reconciliation note 2) |

### 1.3 Non-negotiable invariants (inputs, not decided here)

| Ref | Invariant |
| :-- | :-- |
| CD-03 | Package layout is provisional. This RFC names **process roles and artifacts**, not package names (CF-12 stays out of scope). |
| CD-04 | Workflow code is deterministic orchestration. All non-deterministic I/O runs in Activities. |
| CD-05 | Authoring compiles to a serializable Graph IR that a generic interpreter executes. Live functions are never serialized into the IR. |
| CD-07 | The control plane is the Backstage New Backend System with `httpAuth`, `PermissionsService`, and fail-closed denials. |
| CD-08 | No raw secrets or live credentials in workflow args, headers, history, or telemetry. Only opaque references cross. |
| CD-09 | Standard OpenTelemetry. No bespoke tracing hooks. |
| CD-13 / CD-14 | Fixed extension points. Invalid configuration or registration fails boot. Registries freeze after boot. |
| CD-15 | A representative upgrade must preserve workflow definitions and **in-flight runs**. |
| 06 §Lightweight `@temporalio/client` Gateway | The control plane talks to Temporal through `@temporalio/client` and returns `202 Accepted`. |
| RFC-001 §2.2 (Draft) | Zones A–D. The Backstage backend and each worker process are separate **composition roots** (Zone D) that bind the same Zone A ports. |
| RFC-002 §2.1 (Draft) | Only platform interpreter code runs in the workflow isolate. The Graph IR is pinned at run start and never re-read live during replay. All attempts of an Activity run the same handler revision. |

RFC-001 and RFC-002 are still `Draft`. This RFC builds on their proposals. If either changes, §2.3 and §2.5 must be re-checked.

### 1.4 Scope

**In scope:**

1. Process roles: control plane, worker, and the Temporal service. Where each may run.
2. The artifact split: what the control plane receives (data) vs. what workers receive (code), and how they stay consistent.
3. How a run is bound to a definition revision and a code version, from start through retries, suspension, and upgrade.
4. How workers build step context without Backstage DI, and which channels may connect workers to the control plane.
5. The task-queue taxonomy and where capacity limits apply.
6. Embedded (co-located) worker rules, if SD-02 allows it.
7. Startup, drain, and shutdown behavior per topology.
8. The data sources for fleet health.

**Out of scope (consumed from other decisions):**

| Topic | Owner |
| :-- | :-- |
| Which topology ships at launch (dev-only embedded, dedicated-only, or embedded low-volume production) | SD-02 (PO). This RFC recommends an option and states what each answer changes. |
| Principal/tenant fields, Token Broker, OBO, service-to-service authentication of callbacks | BD-05, SD-08; canonical tenant meaning and required scoping from ADR-001 |
| Checkpoint authority, `CheckpointStore`, run projections, operation-ledger store placement | BD-02, OWN-01 (the other half of `3.2.UR-01`) |
| Run-event schema, cursors, and the distributed event transport | BD-06 (this RFC only requires that the transport is not process-local) |
| Determinism boundary, retry ownership, failure dispositions | RFC-002 |
| Revision identity algorithm (digest vs. sequence) | `3.1.PL-05` (01) |
| Tenant admission quota thresholds and counter semantics | Pass 02 within ADR-001's administrative-boundary model (this RFC only places enforcement) |
| Sandbox worker fleet for untrusted execution | SD-11 (this RFC reserves its queue class) |
| Local-companion / hybrid task queues | SD-10 |
| Staged agent rollouts and product-level rollback | SD-21 (distinct from code deployment versioning here) |
| Package names and repository layout | CD-03, CF-12 |
| Kubernetes sizing (replica counts, CPU/memory) | Deployment guide. Discovery numbers in 02 §Headless Worker Deployment Topology are examples, not requirements. |

## 2. Proposed Architecture & Shared Contracts

> Everything in this section is a **proposal** for review, not an approved decision.

### 2.1 Three separate axes

SD-02 and CF-01 combine three questions. This RFC treats them separately:

| Axis | Question | Proposal |
| :-- | :-- | :-- |
| **A. Temporal service placement** | Where does the Temporal *server* run? | **Always outside the Backstage process.** Production uses an operator-managed Temporal cluster or Temporal Cloud. Local development uses the Temporal CLI dev server (`temporal server start-dev`, optionally with SQLite file persistence) as a **separate process**. A Temporal server is never bundled inside the Backstage runtime. See Decision D and Q1. |
| **B. Worker process placement** | Does the Temporal *worker* run in its own process or inside the Backstage backend? | **Dedicated worker processes in production.** A **co-located** worker inside the Backstage backend is allowed only where SD-02 allows it, and only under the rules in §2.8. See Decision A. |
| **C. Control-plane role** | What does the Backstage backend do? | **Dispatch, govern, and observe. Never execute steps.** Even when a co-located worker shares its process, the control-plane code path is unchanged. |

### 2.2 Process roles and composition roots

```mermaid
flowchart LR
    Client["Browser / API client"]
    subgraph CP["Backstage backend — composition root: control plane"]
        Ingress["httpAuth → PermissionsService → admission<br/>→ Revision Catalog → advisory input validation"]
        TC["@temporalio/client<br/>start · signal · update · query · cancel"]
        SSE["SSE endpoints"]
        Internal["Internal service API<br/>(worker callbacks; auth per BD-05)"]
        Colo["Optional co-located worker module<br/>(only if SD-02 allows; same bootstrap as Worker)"]
    end
    Temporal[("Temporal service<br/>external; never inside Backstage")]
    subgraph W["Worker — composition root: worker<br/>Deployment Version = {deploymentName, buildId}"]
        Bundle["Prebuilt interpreter bundle<br/>+ bundled DefinitionManifests (no author code)"]
        Handlers["Handler registry (author code)<br/>+ Zone A ports bound to adapters"]
        Health["Pod-local health / metrics only"]
    end
    Events[["Event transport (BD-06)"]]
    Deps["Model providers · capability targets<br/>stores · OTel collector"]

    Client --> Ingress --> TC --> Temporal
    W -- "outbound gRPC polling" --> Temporal
    Colo -. "polls (same rules as W)" .-> Temporal
    Handlers -- "outbound only" --> Deps
    Handlers -- "outbound only" --> Internal
    Handlers --> Events --> SSE --> Client
```

| Role | Runs | Must not |
| :-- | :-- | :-- |
| **Control plane** (Backstage backend) | Authentication, authorization, admission, input validation against manifest JSON Schema, Temporal client commands, SSE, operator APIs, the internal service API for workers, and the Revision Catalog | Import handler code. Execute steps or Activities. Hold driver/provider credentials needed only by workers (in dedicated mode). Depend on a worker being reachable. |
| **Worker** | The interpreter workflow (from a prebuilt bundle) and all Activities. Builds `StepExecutionContext` from its own composition root. | Accept public ingress. Use Backstage `coreServices` from handlers. Read live definitions from the control plane during replay. |
| **Temporal service** | Durable history, task queues, timers, schedules, and version routing | Run inside the Backstage process (Axis A) |

### 2.3 Artifact split: data to the control plane, code to workers (`3.1.PL-01`, T3, T4)

`.compile()` already yields `graphIR` and `handlers` (01 §`.compile()`). This RFC proposes that the **build**, not the running control plane, separates them into two artifacts:

1. **`DefinitionManifest` (data):** A deterministic JSON projection produced at build time from each compiled blueprint. It contains the Graph IR, JSON Schema projections of input/output, UI metadata, the RFC-001 extension manifest, and required capabilities. CI validates it with the pure `.compile()` topology checks.
2. **Worker artifact (code):** One immutable build that contains:
   - the platform interpreter workflow bundle, built ahead of time (for example with `bundleWorkflowCode`), that embeds the `DefinitionManifest`s it serves (data only, no author closures; RFC-002 §2.1);
   - the handler registry for exactly those manifests;
   - the worker composition root.

**Consequences:**

- **The control plane never imports handler code** (resolves T4). It receives manifests, not `WorkflowBuilder` instances. Option B2 keeps `agentWorkflowExtensionPointRef` as a *manifest* registration path. B1, the recommended option, removes the need for it (Q4).
- **One path in every mode** (resolves T3). A co-located worker loads the same worker artifact through the same bootstrap. Neither mode reads a live in-memory registry populated by Backstage modules.
- **Control-plane validation is advisory; worker validation is authoritative.** The control plane validates input against the manifest's JSON Schema for a fast `400`. The worker re-validates with the authoritative schema (for example Zod) in the first Activity, because two schema representations can drift. A worker-side rejection is a terminal, user-visible failure; the error code is OWN-10's.
- **Revision identity must cover code, not only IR.** Two builds can produce the same IR with different handler code. The manifest therefore carries a `handlersDigest` alongside the IR `revision` (Q5, with `3.1.PL-05`).

### 2.4 Revision Catalog and run start (`3.6.PL-01`)

The control plane keeps a **Revision Catalog**: which `(definitionId, revision, handlersDigest)` triples exist, and which Worker Deployment Versions serve them.

- **Registration:** On boot, a worker publishes its `WorkerDeploymentIdentity` and manifests to the control plane's internal service API. This is idempotent by digest. A manifest whose digest doesn't match its content is rejected and fails worker boot (CD-14). Alternatives are CI publication or a shared table (Q6).
- **Servability:** A revision may be started only while at least one serving deployment version is Temporal's **Current** or **Ramping** version (Temporal's version status APIs are the source of truth, not a worker heartbeat in the catalog). The catalog never serves runs itself. It only answers "may the control plane start this revision now?"
- **Default revision:** A start request without an explicit revision resolves to the revision served by the Current version. A request for any other revision must name it, and must be authorized for it (BD-05/SD-13 decide the permission).

```mermaid
sequenceDiagram
    participant C as Client
    participant CP as Control plane
    participant RC as Revision Catalog
    participant T as Temporal
    participant W as Worker (Current version)

    C->>CP: POST start {definitionId, input}
    CP->>CP: httpAuth, TenantResolver, PermissionsService, admission (ADR-001)
    CP->>RC: resolve(definitionId) → {revision, handlersDigest}
    CP->>CP: validate input against manifest JSON Schema (advisory)
    CP->>T: startWorkflow(interpreter, args{envelope, definitionRef, input|inputRef}, versioning: Pinned)
    CP-->>C: 202 Accepted {runId}
    T->>W: workflow task (routed to Current deployment version)
    W->>W: load bundled manifest by definitionRef, verify digest
    W->>T: schedule Activities on handler queues (same deployment version)
```

### 2.5 Version routing and revision pinning (`3.2.PL-01`, RFC-002 Q15, T5, CD-15)

**Proposal (Decision C, Option C1):** Use Temporal **Worker Versioning** (Worker Deployments and Deployment Versions identified by `{deploymentName, buildId}`) with the **Pinned** versioning behavior for the interpreter workflow.

Temporal documents that a Pinned workflow completes on the Deployment Version where it started, and that its Activities go to that same version. The exception is a task queue that has no workers in that version: its Activities go to the Current version of their own queue. ([Temporal docs: Worker Versioning](https://docs.temporal.io/production-deployment/worker-deployments/worker-versioning); [`VersioningBehavior`](https://typescript.temporal.io/api/enums/proto.temporal.api.enums.v1.VersioningBehavior).) That gives:

| Guarantee | Mechanism |
| :-- | :-- |
| Replay sees the same interpreter code and IR | The pinned version contains the interpreter bundle and the bundled manifests. The IR is loaded by `definitionRef` from the bundle, not re-read live (RFC-002 §2.1). |
| **Every attempt of an Activity runs the same handler revision** (answers RFC-002 Q15) | Pinned routing, plus **invariant V1:** every task queue that executes handler code is polled by workers of **every** deployment version that serves a revision. Different pod pools may poll different queues, as long as they share the deployment name and build ID. |
| Defense in depth against the documented exception | **Invariant V2:** each Activity input carries `definitionRef` and `handlersDigest`. A worker whose registry doesn't hold that digest rejects the task with a non-retryable `revision_unavailable` failure and an operator alert. It never falls back to a "nearby" revision. |
| New runs never start on draining code | Temporal starts Pinned workflows only on the Current or Ramping version. |

**Upgrade path for long runs (CD-15):** Runs can suspend for days on approval or re-consent (`3.2.PL-03`, `3.2.PL-17`). Pinning means the old version must stay deployed until its pinned runs finish. Proposal:

1. **Default:** Keep each deployment version polling until Temporal reports it drained. Old versions may scale down to a minimal poller set `[TBD: threshold]`.
2. **Upgrade on `continueAsNew`:** At safe points (for example, history-size rollovers already required by 02 §Temporal Production Safeguards), the interpreter may continue-as-new onto the Current version. It may do so only if the Current version serves the **same** `(revision, handlersDigest)`. Moving a run to a *different* revision is a mid-flight migration (`.configureVersion`, SD-15), not a deployment concern.
3. **Retention ceiling:** If a version must be retired before it drains, an operator action lists its open runs and chooses, per run, between waiting, terminating with an audited reason, or (if SD-15 ships) migrating. Nothing is silently re-routed (Q7).
4. **Interpreter fixes:** Platform interpreter changes still use `patched` / `getVersion` (RFC-002 §2.7), so that an upgrade-on-continue-as-new and any future Auto-Upgrade adoption stay replay-safe.

**Maturity check:** Worker Versioning requires recent SDK and server versions (TypeScript SDK 1.12+ per the Temporal docs). The launch Temporal server, Temporal Cloud, and TypeScript SDK must support the APIs used here. A spike must confirm this before acceptance (Q8). If it can't, use Option C2 (version-suffixed queues) with the same V1/V2 invariants.

### 2.6 Worker context hydration (`3.2.PL-01`)

Context crosses the boundary as **serializable references only** (CD-08). It's rebuilt per Activity attempt from the worker's own composition root:

1. **Run envelope:** The interpreter receives a `RunEnvelope` in its start args (durable, replay-visible). An infrastructure interceptor (RFC-001 Lane 3) propagates the envelope's identity references and `traceparent` to Activities through Temporal headers. Under ADR-001 and RFC-201, the verified `tenantId` is also attached as an indexed Temporal search attribute and a derived context header for admission quotas, rate limiting, and provider/driver routing. These are non-secret claims, not authorization proof. **BD-05 owns the remaining identity fields**; this RFC defines only the slot and the rule that it holds opaque references.
2. **Port bindings:** The worker composition root binds RFC-001 Zone A ports (`ModelExecutor`, `CapabilityGateway`, memory, stores, `ArtifactSink`, logger) to adapters at boot. Configuration is validated at boot (CD-14). Secrets are environment-injected (07 §Environment-Driven Credentials Policy).
3. **Per-attempt context:** `executeStepActivity` resolves the handler by `(definitionRef, handlersDigest, nodeId)`, builds a tenant-scoped `StepExecutionContext` from (1) and (2), and binds per-attempt authority through the Token Broker (BD-05). Short-lived tokens are minted inside the attempt and discarded with it (02 §Out-of-Process Worker Reconciliation for `ctx.auth.getPluginRequestToken()`).
4. **No Backstage DI in handlers, in any mode.** A co-located worker binds the same ports. It may reuse a Backstage-provided resource (for example a database connection pool) **only** through the same adapter interface a dedicated worker uses (Q9).

### 2.7 Channels between processes

| Channel | Direction | Allowed for | Rule |
| :-- | :-- | :-- | :-- |
| **Temporal** | Control plane → Temporal ← worker | All run commands: start, signal, update, query, cancel, terminate | The **only** command path. The control plane never calls a worker directly. Workers never receive inbound calls. |
| **Internal service API** | Worker → control plane | Manifest registration (§2.4); bridges that discovery proposes for permission evaluation and profile lookup (06 §Internal Backstage Policy Evaluation Bridge; 06 §Ingress Principal Extraction) | Called **only from Activities**, never from workflow code. Service-authenticated and tenant-scoped (mechanism: BD-05). Fail closed. Control-plane unavailability maps to a retryable dependency disposition (RFC-002 §2.3), never to "allow". Whether each bridge exists at all is decided by BD-05 / SD-13. |
| **Event transport** | Worker → transport → control plane SSE | Run events and stream chunks | Must be cross-process (resolves T8). Schema, cursors, and backend belong to BD-06. Event delivery never gates run progress. |
| **Shared stores** | Both | Run projections, artifacts, audit, ledger | Placement and authority: BD-02. Neither side relies on in-memory state that the other wrote. |
| **Telemetry** | Both → OTel collector | Traces, metrics, logs | CD-09. Each composition root installs the OTel SDK once (RFC-001 §2.5). |
| **Health/metrics endpoint** | Pod-local → kubelet / scraper | Liveness, readiness, metrics | Cluster-internal only, with no public ingress and no run commands (resolves T6). |

**Prohibited in every mode:** a process-local event emitter shared between worker and SSE; handlers reaching Backstage services through module globals; control-plane code paths that behave differently when a co-located worker is present.

### 2.8 Co-located (embedded) worker rules — only if SD-02 allows it

If SD-02 allows an embedded worker anywhere, it is a **co-located dedicated worker**, not a separate execution path:

1. **Same artifact and bootstrap.** A Backstage backend module starts the worker bootstrap from §2.3 in-process. It loads the same worker artifact, registers through the same internal API contract (it may short-circuit the transport but not the checks), and polls the same queues under its own `WorkerDeploymentIdentity`.
2. **Explicit, profile-gated opt-in.** The mode is set by a validated config key (for example `worker.mode: colocated | none`). Boot fails if the deployment profile is one SD-02 doesn't allow (for example `production` under Option A1).
3. **Process-global conflicts resolved by the host.** The Temporal `Runtime` is installed once per process, and Backstage's composition root owns the OTel SDK. In co-located mode the Backstage root installs both, and the worker module consumes them. The worker module must not install its own.
4. **Bounded resource share.** Separate, conservative slot and cache limits for co-located workers `[TBD: threshold]`, so that worker load can't starve the Backstage API.
5. **No self-eviction.** `ctx.health.flagLivenessFailure()` must not recycle the Backstage process (resolves T7). In co-located mode it only quarantines the run (02 §Preventing Poison-Pill Pod Eviction Storms, step 1) and raises an operator alert.
6. **Conformance.** The same end-to-end conformance suite runs against both co-located and dedicated topologies in CI. That includes restart recovery, approval suspend/resume, cancellation, and a version rollover.
7. **Security disclosure.** Co-locating places worker secrets (model and provider credentials, Token Broker client credentials) inside the Backstage process. Operators must be told this expands the Backstage blast radius.

If SD-02 chooses dedicated-only (Option A2), this section becomes a **prohibition**: Backstage has no worker module, and local development runs the worker as a second process.

### 2.9 Task-queue taxonomy and capacity (`3.2.PL-16`)

Launch proposal, with namespacing and exact names left to the 02 pass:

| Queue class | Carries | Scales on | Launch status |
| :-- | :-- | :-- | :-- |
| `interpreter` | Workflow tasks for the generic interpreter (and child runs) | Workflow-task backlog, sticky-cache pressure | Proposed |
| `act.reasoning` | Model-call and streaming Activities | Schedule-to-start lag, memory | Proposed |
| `act.capability` | `CapabilityGateway` invocations | Schedule-to-start lag, upstream rate limits | Proposed |
| `act.light` | Short platform Activities (persistence, event emission, routers/code nodes if RFC-002 Q1 doesn't make them local Activities) | Backlog | Proposed |
| `act.provider.<instance>` | Per-provider-instance write/async capabilities (02 §Per-Provider Task Queues) | Provider rate limits | **Open** (Q10; RFC-002 Q5 depends on it) |
| `act.sandbox` | Untrusted execution | — | Reserved for SD-11. If adopted, it must satisfy V1 or run only platform-owned, non-author code. |
| `local-node:*` | Local companion | — | Out of scope (SD-10). User-hosted pollers can't be part of a platform deployment version, so this class can't satisfy V1 as written and needs its own pinning rule. |

**Capacity:**

- **Per-queue worker limits:** Each pod pool sets explicit concurrent workflow-task, Activity, and cached-workflow limits, or a resource-based tuner (02 §Temporal Worker Memory & Concurrency Governance). Optional server-side per-queue Activity rate caps apply. These are worker-deployment configuration validated at boot.
- **Tenant admission quotas** are **not** a worker concern. They're enforced before `startWorkflow` in the control plane, and before child-run start in the interpreter (through an Activity), against a shared counter store (BD-02). ADR-001 fixes the administrative boundary; pass 02 owns quota thresholds and counter semantics. The same verified `tenantId` keys rate limiting and provider/driver routing overrides.

### 2.10 Lifecycle: startup, drain, shutdown (`3.2.PL-13`)

| Phase | Dedicated worker | Co-located worker |
| :-- | :-- | :-- |
| **Startup** | Validate config → install OTel and Temporal `Runtime` → bind ports → verify manifest digests → register with catalog → start polling → readiness `ready` | Same steps inside the Backstage boot. Backstage readiness doesn't depend on worker registration, so the API stays available if the worker can't start (Q11). |
| **Drain** (`SIGTERM` / rollout) | Readiness flips → `worker.shutdown()` stops polling → in-flight Activities get a bounded grace period, heartbeat, and run `ctx.lifecycle` shutdown hooks (02 §Worker Graceful Shutdown) → flush telemetry → exit. Grace period < orchestrator termination grace `[TBD: threshold]`. | Driven by Backstage's root lifecycle shutdown hook, inside the same overall budget |
| **Abandoned work** | Heartbeat and `scheduleToClose` timeouts return work to Temporal. Recovery semantics belong to RFC-002 and pass 02. Topology only guarantees that a worker death never needs a control-plane action to resume pinned runs while the version still has pollers. | Same |
| **Version retirement** | See §2.5 (drain status, retention ceiling, audited operator action) | Same |

### 2.11 Fleet observability (`3.6.PL-09.1`, `3.7.PL-11`)

- **Sources of truth:** Temporal APIs (task-queue and Worker Deployment description, version drainage status, visibility queries for stalled runs) plus OTel metrics from workers. The control plane **never** probes workers directly. They have no inbound API.
- **Mandatory resource attributes** on worker telemetry: `service.name`, deployment name, build ID, worker mode (`dedicated` | `colocated`), task-queue class, and pod pool. These make the metrics in 07 §Worker-Fleet Telemetry sliceable by version and queue. 07 owns the metric standard.
- **Operator dashboard (`3.6.PL-09.1`):** Reads these sources through the control plane's authorized operator API. Recovery actions are Temporal commands issued by the control plane with audit. Break-glass authority belongs to `3.6.PL-09.2` / BD-05.

### 2.12 Shared contracts (illustrative TypeScript)

```typescript
/** Build-time, data-only projection of one compiled workflow. The only definition artifact the control plane consumes. */
export interface DefinitionManifest {
  readonly manifestSchemaVersion: 1;
  readonly definitionId: string;
  /** Canonical IR identity. Algorithm owned by 3.1.PL-05. */
  readonly revision: string;
  /** Digest of the built handler code for this definition (Q5). */
  readonly handlersDigest: string;
  readonly graphIR: SerializedGraphIR;
  readonly inputJsonSchema: JsonSchema;
  readonly outputJsonSchema?: JsonSchema;
  readonly stateSchemaVersion: string;
  readonly requiredCapabilities: readonly CapabilityRequirement[];
  /** RFC-001 extension manifest. */
  readonly extensions: readonly ExtensionManifestEntry[];
  readonly ui: DefinitionUiMetadata;
}

/** Published by each worker at boot. One deployment version may span several pod pools and task queues. */
export interface WorkerDeploymentIdentity {
  readonly deploymentName: string;
  readonly buildId: string;
  readonly mode: 'dedicated' | 'colocated';
  readonly taskQueues: readonly string[];
  readonly serves: readonly DefinitionRef[];
}

export interface DefinitionRef {
  readonly definitionId: string;
  readonly revision: string;
  readonly handlersDigest: string;
}

/** Interpreter start arguments. Serializable; references only (CD-08). */
export interface InterpreterStartArgs {
  readonly envelope: RunEnvelope;
  readonly definitionRef: DefinitionRef;
  /** Inline when small; claim-check reference otherwise (payload policy: BD-02). */
  readonly input: SerializedPayload | PayloadRef;
}

/** Durable run envelope. Tenant meaning is fixed by ADR-001; remaining identity field shapes are owned by BD-05 / RFC-201 and are placeholders here. */
export interface RunEnvelope {
  readonly envelopeVersion: 1;
  readonly runId: string;
  readonly tenantRef: OpaqueRef;
  readonly initiatorRef: OpaqueRef;
  readonly grantRef?: OpaqueRef;
  readonly trigger: 'interactive' | 'api' | 'schedule' | 'webhook' | 'child';
  readonly parentRunId?: string;
}

/** Carried on every handler-executing Activity so a worker can reject a mis-routed task (invariant V2). */
export interface HandlerActivityInput {
  readonly definitionRef: DefinitionRef;
  readonly nodeId: string;
  /** From RFC-002 §2.5. */
  readonly operationRef: OperationRef;
}
```

## 3. Alternatives Considered & Trade-offs

### Decision A — Worker process placement (CF-01; recommendation for SD-02)

#### Option A1: Dedicated in production; co-located only for development, test, and evaluation profiles (Recommended)

- **Pros:**
  - Production gets the isolation discovery argues for: independent scaling on queue backlog, worker OOMs or CPU spikes never degrade the Catalog or TechDocs, outbound-only worker perimeter, and driver credentials kept out of Backstage.
  - Low-friction local development and Backstage-only evaluation installs are preserved.
  - The co-located rules in §2.8 keep it to one code path.
- **Cons / Risks:**
  - A second topology doubles part of the CI matrix (§2.8 item 6).
  - The convenience is modest: a Temporal service is still a separate process (Axis A), so co-location saves only one process.
  - The profile gate must be robust, or "dev-only" leaks into production.

#### Option A2: Dedicated only, everywhere

- **Pros:**
  - One topology and no co-location rules.
  - Matches 02 §Standalone Temporal Worker Microservice literally.
  - Development behaves like production.
- **Cons / Risks:**
  - Local development and demos need a second process (one more script or compose service).
  - Small evaluation installs need container orchestration on day one.

#### Option A3: Co-located also allowed for low-volume production

- **Pros:**
  - Cheapest small deployments, closest to 02 §Temporal Worker Deployment Topologies as written.
- **Cons / Risks:**
  - A poison-pill step, OOM, or event-loop stall takes down the Backstage API.
  - Worker credentials sit inside Backstage.
  - "Low volume" has no enforceable threshold.
  - Upgrades of Backstage and workers are coupled, which makes version retention (§2.5) harder: old versions must keep running *inside old Backstage replicas*.
  - Operators will inevitably run it at higher volume.

### Decision B — Definition distribution across the boundary (T3, T4)

#### Option B1: Build-time `DefinitionManifest`, catalog fed by worker registration (Recommended)

- **Pros:**
  - The control plane never imports handler code.
  - The catalog naturally answers which revisions are runnable.
  - CI validates manifests.
  - Version skew is visible and enforceable.
- **Cons / Risks:**
  - Requires a build step and a registration API.
  - The control plane can't offer a revision until a worker registers it.
  - JSON Schema and authoritative-schema validation can drift (mitigated by authoritative worker-side validation).

#### Option B2: Control plane imports the definition packages (extension-point registration)

- **Pros:**
  - Familiar Backstage pattern (06 §Canonical Plugin & Module Topology).
  - No registration API is needed.
- **Cons / Risks:**
  - Importing a definition pulls its handlers and their dependencies into the Backstage bundle, which contradicts 02 §Standalone Temporal Worker Microservice.
  - The control plane and workers can silently disagree on revision during rollouts.
  - Backstage restarts are needed to expose new definitions.

#### Option B3: Control plane passes the IR by value in start args

- **Pros:**
  - Works with any versioning behavior.
  - The workflow never depends on bundled data.
- **Cons / Risks:**
  - History grows by the IR size on every run and every continue-as-new.
  - The control plane becomes the authority for which IR runs, even though it can't verify that a worker holds matching handlers.
  - It still needs a revision check on the worker.

### Decision C — Version routing (T5, RFC-002 Q15)

#### Option C1: Temporal Worker Versioning, Pinned (Recommended)

- **Pros:**
  - Server-enforced per-run pinning of workflow and Activities.
  - Native drainage status for retirement.
  - Recommended by Temporal for runs that shouldn't change code mid-flight.
  - Upgrade-on-continue-as-new supports CD-15.
- **Cons / Risks:**
  - Long suspensions keep old versions alive, at a cost.
  - Requires recent server and SDK support (Q8).
  - The documented "queue not present in version" exception needs invariants V1 and V2.

#### Option C2: Version-suffixed task queues (`…-v{version}`)

- **Pros:**
  - Works on any Temporal version.
  - Explicit and easy to reason about.
- **Cons / Risks:**
  - Routing, drainage tracking, and cleanup are hand-built.
  - Every queue class multiplies by live versions.
  - Child runs and schedules must carry the suffix.
  - Easy to misroute a retry.

#### Option C3: Auto-Upgrade with `patched` everywhere and multi-revision worker images

- **Pros:**
  - No old-version retention.
  - Runs move forward with deployments.
- **Cons / Risks:**
  - Author code would need replay-compatibility discipline, or every image must carry every live handler revision, which isn't practical with npm dependency graphs.
  - It contradicts RFC-002's rule that author code needs revision pinning rather than version markers.

### Decision D — Temporal service for development (Axis A, T2)

#### Option D1: External process (Temporal CLI dev server locally, cluster or Cloud in production) (Recommended)

- **Pros:**
  - The same client and worker code in every environment.
  - The dev server is a supported, single-binary tool with optional SQLite persistence.
  - No server code enters the Backstage dependency tree.
- **Cons / Risks:**
  - One extra process locally.

#### Option D2: Bundle a Temporal server inside the Backstage runtime

- **Pros:**
  - A single process for demos.
- **Cons / Risks:**
  - No supported in-process server for Node.
  - Spawning a server binary from Backstage couples lifecycles and makes durability depend on the Backstage pod's filesystem.
  - Mixes test tooling (`@temporalio/testing`) into production paths.

## 4. Failure Modes, Security & Operational Impact

### 4.1 Failure modes

| Failure | Behavior under this proposal |
| :-- | :-- |
| Worker pod crash / OOM | In-flight Activities time out by heartbeat or `startToClose` and retry on another pod of the **same version** (RFC-002 dispositions). The control plane and other pods are unaffected. In co-located mode the Backstage replica is lost too (A1 restricts this to non-production). |
| Control plane down | Running workflows continue. Starts, signals, and SSE are unavailable. Activities that need the internal service API get a retryable dependency failure, or suspend per RFC-002, never fail open. |
| Temporal unavailable | Starts return `503` with a structured error (OWN-10). There's no local fallback execution path in the control plane. Workers retry polling. |
| Version skew during rollout | New runs go to the Current version. Pinned runs stay on their version. The catalog refuses revisions with no Current/Ramping server. |
| Misrouted handler Activity (queue missing from a version) | V2 rejects it non-retryably with an operator alert. V1 is checked at deploy time (Q12). |
| Revision retired with open runs | Blocked by default. An audited operator action is required (§2.5). |
| Poison-pill step | Quarantine first, then (dedicated only) pod recycle. Never an eviction storm (02 §Preventing Poison-Pill Pod Eviction Storms). |
| Event transport down | Runs progress. Events are delayed or replayed per BD-06. |
| Manifest/handler mismatch at boot | The worker fails boot (CD-14) and never polls. |

### 4.2 Determinism and replay

- The workflow bundle is prebuilt per build ID and contains no author code (RFC-002 §2.1). Replay CI (`3.2.PL-14`) runs archived histories **against each build that will serve them**, including the upgrade-on-continue-as-new path.
- Bundled manifests are static data in a pinned version, so loading IR by `definitionRef` is deterministic. **This holds only under Pinned behavior.** If C3 (Auto-Upgrade) were ever adopted, IR loading must switch to by-value (B3) or a recorded Activity result.

### 4.3 Security

- **Credentials:** Worker secrets are environment-injected per pod pool. In dedicated mode the control plane holds no model-provider or driver credentials it doesn't use itself. Only opaque references cross Temporal (CD-08). Per-attempt authority comes from BD-05.
- **Network:** Workers are outbound-only, inside the private perimeter (07 §Outbound-Only Worker Perimeter Isolation). The health/metrics endpoint is cluster-internal.
- **Internal service API:** This is a new privileged surface. It needs service authentication, tenant scoping, rate limits, and audit. Its callers are workers only (BD-05). A compromised worker could call it, so each endpoint authorizes the *run's* principal and tenant, not the worker's identity alone.
- **Least privilege by pool:** Pools that serve different queue classes can receive different credential sets, for example a reasoning pool with no SCM write credentials. This is a deployment recommendation now. It becomes mandatory if SD-11 adopts a sandbox class.
- **Co-located mode** widens the Backstage blast radius (§2.8 item 7).

### 4.4 Operational cost and observability

- **Cost:** Old versions are retained until drained. The mitigation is minimal pollers for draining versions plus the retention ceiling (Q7).
- **Scaling signals:** Schedule-to-start lag and backlog per queue class, with CPU/memory as secondary signals (02 §Headless Worker Deployment Topology). The replica numbers in discovery are examples.
- **Telemetry:** The resource attributes in §2.11 are mandatory. Telemetry failure never affects run outcome (RFC-001).

## 5. Open Questions & Resolution Checklist

- [ ] **Q1 — SD-02 wording (PO):** Split SD-02 into (a) worker placement and (b) Temporal service bundling. Confirm D1: a Temporal server is never bundled inside Backstage.
- [ ] **Q2 — SD-02 answer (PO):** A1 (recommended), A2, or A3. If A1, list the deployment profiles where co-location is allowed (development, test, evaluation).
- [ ] **Q3 — Single-node evaluation installs:** Under A1, may an "evaluation" profile run co-located on a shared host with real integrations, or only with test fixtures (SD-07)?
- [ ] **Q4 — Extension point fate:** Under B1, retire `agentWorkflowExtensionPointRef`, or keep it as a manifest-only registration path for Backstage-hosted catalogs? Coordinate with RFC-001 §2.6 and CD-13.
- [ ] **Q5 — Revision identity (with `3.1.PL-05`, SD-19):** Is `handlersDigest` part of the revision identity, or a separate code identity recorded on the run? How is it computed reproducibly (bundle digest vs. source digest)?
- [ ] **Q6 — Catalog feed:** Worker registration at boot (proposed), CI publication, or both? Where is the catalog stored (BD-02)?
- [ ] **Q7 — Version retention ceiling:** Maximum time a draining version is kept `[TBD: threshold]`. What the operator action offers when the ceiling is reached. Whether this ties to the maximum suspension TTL in `3.2.PL-03` / `3.2.PL-17`.
- [ ] **Q8 — Worker Versioning readiness:** Spike confirming the target Temporal server, Temporal Cloud, and TypeScript SDK support Worker Deployments with Pinned behavior, drainage status, and upgrade-on-continue-as-new. If not, fall back to C2.
- [ ] **Q9 — Co-located resource reuse:** May a co-located worker reuse Backstage-provided pools (database, cache) through the port adapters, or must it open its own connections to keep failure domains separate?
- [ ] **Q10 — Per-provider queues at launch:** Adopt `act.provider.<instance>` at launch (it affects RFC-002 Q5's cooldown effectiveness), or defer?
- [ ] **Q11 — Co-located startup coupling:** If the co-located worker fails to start, does the Backstage backend still boot (proposed), or fail boot under CD-14?
- [ ] **Q12 — Enforcing V1:** How deployment tooling proves every handler queue is polled by every serving version (deploy-time check against Temporal's deployment description, CI manifest check, or both).
- [ ] **Q13 — Internal service API scope (BD-05 / SD-13):** Which worker-to-control-plane bridges exist at launch (permission evaluation, profile lookup, registration only)? Their authentication mechanism.
- [ ] **Q14 — Worker configuration source:** Should workers load the Backstage config schema (`app-config` with `config.d.ts` validation) for parity, or a separate worker config schema?

## 6. Subsystem Responsibility & Target REQ Mapping

To be finalized once the RFC converges. All REQ IDs are `TBD` until the SUBSYSTEM passes assign them.

| Subsystem | Canonical Responsibility | Target REQ Block / IDs |
| :-------- | :----------------------- | :--------------------- |
| `01 workflow-authoring-sdk` | `.compile()` output split into a deterministic `DefinitionManifest` and a handler registry; manifest schema and digest inputs (with `3.1.PL-05`); build-time manifest validation. | `REQ-1xx` (TBD) |
| `02 durable-execution-engine` | Process roles; worker composition root and bootstrap; Pinned version routing and invariants V1/V2; IR loading by `definitionRef`; upgrade-on-continue-as-new; task-queue taxonomy and per-queue capacity; drain/shutdown lifecycle; co-located worker rules (if SD-02 allows). | `REQ-2xx` (TBD) |
| `06 backstage-control-plane` | Dispatch-only control plane; Revision Catalog and servability check; advisory input validation; internal service API surface (contracts from BD-05); profile-gated co-located worker module (if allowed); fleet-health operator API and dashboard data sources. | `REQ-6xx` (TBD) |
| `07 nfrs-security-observability` | Mandatory worker telemetry resource attributes; fleet metrics and alerts standard; outbound-only perimeter and pod-local health endpoint rule; co-located security disclosure; conformance-suite requirement across topologies. | `REQ-0xx` (TBD) |
| `04 tool-and-capability-registry` *(consumer)* | Capability adapters bound in the worker composition root; least-privilege credential sets per pool. | `REQ-4xx` (TBD) |
| `05 context-memory-and-rag` *(consumer)* | Store adapters bound identically in worker and control-plane roots; catalog storage per BD-02. | `REQ-5xx` (TBD) |

**Capability-map responsibilities:**

| ID | This RFC | Relies on |
| :-- | :-- | :-- |
| `3.1.PL-01` | **Constrains**: `.compile()` output must be splittable into a data-only manifest and a handler registry | Primitive set and topology validation (01); router placement (RFC-002) |
| `3.2.PL-01` | **Owns** where the interpreter and Activities run, version routing, and IR loading | Determinism boundary (RFC-002) |
| `3.2.PL-13` | **Owns** drain/shutdown per topology and version retirement | Recovery semantics and dispositions (RFC-002) |
| `3.2.PL-16` | **Owns** the queue taxonomy and per-queue capacity placement. **Constrains** where tenant admission is enforced. | Tenant meaning from ADR-001; admission thresholds/counter semantics from pass 02; counter store from BD-02 |
| `3.2.UR-01` | **Owns** the worker-topology half | Checkpoint authority half (BD-02) |
| `3.6.PL-01` | **Constrains**: lifecycle APIs reach runs only through Temporal; start resolves a servable revision | Rollback semantics (BD-02); authorization (BD-05) |
| `3.6.PL-09.1` | **Constrains**: fleet health comes from Temporal APIs and OTel, never from direct worker probes | Dashboard design (06); break-glass (`3.6.PL-09.2`) |
| `3.7.PL-11` | **Owns** the topology dimensions on worker metrics | Metric and alert standard (07) |

**Contracts consumed, not defined:**

- RFC-001: zones, composition roots, infrastructure interceptor lane, OTel installation
- RFC-002: interpreter-only workflow code, pinned IR, dispositions for dependency failures, `OperationRef`
- BD-05: `RunEnvelope` identity fields, Token Broker, internal API authentication
- BD-02 / OWN-01: catalog, counter, and run-projection stores; payload claim-check
- BD-06: cross-process event transport
- ADR-001: single-organization tenancy, administrative-boundary propagation, and admission/routing scope
- SD-10 / SD-11: local and sandbox queue classes
- SD-15: mid-flight migration between revisions
- SD-19: whether `DefinitionManifest` and `RunEnvelope` are public stable surfaces
- `3.1.PL-05`: revision identity algorithm

## 7. Sources

- `docs/discovery/01-workflow-authoring-sdk.md` — §Three-Tier Monorepo Package Split for Worker Portability; §`.compile()` — Static Topology Verification & Sealed Blueprint Finalizer; §`ctx.health.flagLivenessFailure(reason)` — Worker Container Eviction Escape Hatch
- `docs/discovery/02-durable-execution-engine.md` — §Worker-Fleet Deployment Lifecycle, Queue Capacity & Abandoned-Run Recovery (P16); §Standalone Temporal Worker Microservice & Determinism Boundary; §Pull-Based Worker Polling & Temporal Scheduling Primitive Selection; §Per-Provider Task Queues, `awaitOperation` Hybrid Wait & Claim-Check Payloads; §Isolated Sandbox Worker Fleet & Split Untrusted/Trusted Execution (queue reservation only); §Hybrid Cloud/Local Routing via User-Scoped Temporal Task Queues (exclusion only); §Temporal Worker Memory & Concurrency Governance; §Temporal Worker Deployment Topologies: Embedded vs. Dedicated Worker Pool; §Decoupled Worker Interceptors: Context Propagation, Logging & OpenTelemetry; §Out-of-Process Activity Context Hydration & Serialization Boundary; §Blueprint Split Across Control Plane & Temporal Workers (`graphIR` vs. `handlers`); §Out-of-Process Worker Reconciliation for `ctx.auth.getPluginRequestToken()`; §Preventing Poison-Pill Pod Eviction Storms on `flagLivenessFailure()`; §Worker Graceful Shutdown & Cancellation Signal Wiring for `ctx.lifecycle`; §Headless Worker Deployment Topology & Version-Isolated Task Queues
- `docs/discovery/06-backstage-control-plane.md` — §Operator Fleet Health & Administrative Recovery Controls (P16); §Stateless `BackstageTemporalBridge` & Commercial Licensing Posture; §Lightweight Backstage `@temporalio/client` Gateway Configuration; §Backstage Extension Point Packaging (`-node` + `createBackendModule`) & Hardened `/execute` Flow; §Control-Plane Isolation & Worker Mode Configuration; §Internal Backstage Policy Evaluation Bridge for Remote Workers; §Ingress Principal Extraction & Internal Identity Resolution Endpoint; §Real-Time SSE Event Broker & Pre-Wire Egress Pipeline (reconciliation note 2); §Headless Control-Plane vs. Worker Pod Separation
- `docs/discovery/07-nfrs-security-observability.md` — §Worker-Fleet Telemetry, Saturation Alerts & Recovery Runbooks (P16); §Environment-Driven Credentials Policy & Pluggable Envelope Encryption; §Boot-First Worker OTel Instrumentation & Container Hardening; §Outbound-Only Worker Perimeter Isolation
- `docs/incoming/ANALYSIS_ANYTHING_LLM.md` — §11 Deployment and coordination (corroborating: a shared SQL database doesn't coordinate in-process work; test mixed-version rollout and worker failure)
- `docs/requirements/RELEASE-SCOPE.md` — §2 (CD-03, CD-04, CD-05, CD-07, CD-08, CD-09, CD-13, CD-14, CD-15); `3.1.PL-01`, `3.1.PL-05`, `3.2.PL-01`, `3.2.PL-13`, `3.2.PL-16`, `3.2.UR-01`, `3.6.PL-01`, `3.6.PL-09.1`, `3.7.PL-11`; §5 resolved SD-01, SD-02, SD-10, SD-11, SD-15, SD-19; §6 CF-01; §7 BD-02, BD-04, BD-05, BD-06
- `docs/adr/ADR-001-single-organization-tenancy.md` — accepted tenant meaning, propagation, and administrative-boundary isolation
- `docs/rfc/RFC-001-portable-core-and-middleware.md` — §2.2 zones; §2.5 composition roots and OTel; §2.6 workers bind the same ports
- `docs/rfc/RFC-002-determinism-retries-and-resilience.md` — §2.1 determinism boundary and pinned IR; Q5 (per-provider queues); Q15 (revision pinning per attempt)
- Temporal documentation — [Worker Versioning](https://docs.temporal.io/production-deployment/worker-deployments/worker-versioning); [`VersioningBehavior` (TypeScript SDK)](https://typescript.temporal.io/api/enums/proto.temporal.api.enums.v1.VersioningBehavior)

## Chat Notes

I've drafted **RFC-200** (`RFC-200-control-plane-worker-topology.md`) at `Draft` status, added its row to `00-RFC-INDEX.md`, and added 11 links to it in `RELEASE-SCOPE.md`. The links are on the 8 capability-map entries plus the SD-02, CF-01 and BD-04 rows. Nothing was validated beyond checking the diffs; the Mermaid diagrams haven't been rendered.

There were no accepted ADRs and no RFC covering this decision. It uses the subsystem 02 ID block, so it's numbered RFC-200 (the block starts at 200, not 201).

**SD-02 mixes two separate decisions.** It describes "embedded" as bundling a Temporal *server* inside Backstage, while CF-01 is about running the *worker* inside Backstage. The RFC treats them separately and proposes the server always runs as its own process, including in local development.

**Main recommendations (proposals, not decisions):**

| Decision                                  | Recommended                                                  | Alternatives                                                 | Main trade-off                                               |
| ----------------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------ | ------------------------------------------------------------ |
| A. Where the worker runs (input to SD-02) | Separate worker processes in production. Running inside Backstage is allowed only for dev, test and evaluation, using the same startup code and a profile check at boot. | Separate everywhere; or inside Backstage also for low-volume production | Easier local development vs. keeping worker failures and credentials away from Backstage |
| B. What crosses the process boundary      | A build step produces a data-only workflow definition file. Workers register these with a catalog in Backstage. Backstage never imports step code. | Backstage imports the workflow packages; or Backstage sends the graph with each run | A build step and registration API vs. Backstage loading worker dependencies and drifting out of version |
| C. Which code version a run uses          | Temporal Worker Versioning, with each run pinned to one deployment version | Version-suffixed task queues; or runs auto-upgrade to new code | Old versions stay deployed until their runs finish (some of which wait days for approval) |
| D. Temporal server in development         | Temporal CLI dev server as a separate process                | Bundle a server inside Backstage                             | One extra local process                                      |

**RFC-002's open question about pinning (Q15)** is answered by two rules:

- Every task queue that runs step code must be served by every deployment version that serves a workflow revision.
- Each Activity carries the expected code digest, and a worker without that code rejects it rather than running something close.

Temporal's docs confirm pinned runs send their Activities to the same version, except when a queue has no workers in that version; the second rule covers that exception.

**Decisions needed from you** (the full list is Q1–Q14 in §5):

- **Q1:** Split SD-02 into "where the worker runs" and "whether to bundle a Temporal server". I couldn't change the SD-02 text in this mode.
- **Q2 / Q3:** The SD-02 answer itself, and whether an evaluation install may run the worker inside Backstage with real integrations.
- **Q5:** Whether the step-code digest is part of the workflow's revision identity. This needs agreement from the 01 pass, which owns revision identity.
- **Q7:** The longest time an old version is kept running for unfinished runs.
- **Q8:** A spike to confirm our Temporal server, Temporal Cloud and TypeScript SDK support pinned Worker Versioning. If they don't, the fallback is version-suffixed queues.
- **Q10:** Whether per-provider task queues ship at launch. RFC-002's cooldown question (Q5) depends on this.
- **Q13:** Which worker-to-Backstage callbacks exist at launch. This needs BD-05 and SD-13.

**Dependent requirements:** all REQ IDs are TBD. §6 assigns them to subsystems 01, 02, 06 and 07, with 04 and 05 as consumers. The RFC honors ADR-001 and doesn't redefine anything owned by BD-02, BD-05, BD-06, SD-10, SD-11, SD-15 or SD-19.

