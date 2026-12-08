# RFC-200: Control-Plane and Worker Topology

- **Status:** Accepted → [ADR-020](../adr/ADR-020-control-plane-and-worker-topology.md)
- **RFC ID:** `RFC-200`
- **Originating Subsystem:** 02 Durable Execution Engine (BD-04 lists 02 as its expected first pass)
- **Impacted Subsystems:** 01 Workflow Authoring SDK, 02 Durable Execution Engine, 06 Backstage Control Plane, 07 NFRs/Security/Observability. 04 (capability adapters on workers) and 05 (store bindings on workers) consume the worker composition contract but don't define it.
- **Related Candidates:** BD-04 (resolves). CF-01 and SD-02 (resolved: dedicated out-of-process Temporal worker pools connected to an external Temporal service only; no embedded worker or bundled server fallback). Answers RFC-002 Q15 (revision pinning per attempt). Consumes CD-03, CD-04, CD-05, CD-07, CD-08, CD-09, CD-13, CD-14, CD-15 and ADR-001 (single-organization tenancy and administrative boundaries). Coordinates with BD-05 (identity crossing the boundary), BD-02 (stores and run state), BD-06 (event transport), SD-10 (local task queues), SD-11 (sandbox fleet), SD-19 (resolved → [ADR-018](../adr/ADR-018-public-stable-surfaces-and-upgrade-evidence-bar.md); Tier 2 `DefinitionManifest`/`graphIR`, `RunEnvelope` `@internal`), SD-21 (product rollout governance).
- **Related Capability Map IDs:** `3.1.PL-01` (`.compile` output split only), `3.2.PL-01`, `3.2.PL-13`, `3.2.PL-16`, `3.2.UR-01` (worker-topology half only), `3.6.PL-01`, `3.6.PL-09.1`, `3.7.PL-11`
- **Dependent REQ IDs:** REQ-011, REQ-026, REQ-040, REQ-044, REQ-046, REQ-048, REQ-101–REQ-104, REQ-106, REQ-112, REQ-121, REQ-124–REQ-126, REQ-132, REQ-135–REQ-136, REQ-200–REQ-201, REQ-203, REQ-226, REQ-232–REQ-234, REQ-239–REQ-240, REQ-300, REQ-303, REQ-305, REQ-307, REQ-309, REQ-313, REQ-316–REQ-317, REQ-332, REQ-528, REQ-600–REQ-604, REQ-612, REQ-616–REQ-622, REQ-627, REQ-631, REQ-638–REQ-639
- **Target ADR(s):** [ADR-020](../adr/ADR-020-control-plane-and-worker-topology.md)

## 1. Problem Statement & Constraints

### 1.1 Why decide this now

Discovery historically described two incompatible deployments of the same platform (**CF-01**): an embedded Backstage worker for local development and low-volume deployments, and a standalone worker that must never be embedded. **SD-02 now resolves that conflict:** only dedicated out-of-process Temporal worker pools are supported, and they connect only to an external Temporal service. The Backstage backend is strictly a Temporal client and event-streaming control plane; it never executes workflows or Activities. The former embedded-worker and bundled SQLite-backed Temporal-server options are rejected in every environment. **WB30 (additive):** workflow code is exposed only through a dedicated V8-sandbox-safe `workflow` entrypoint (zero Node I/O, secret resolvers, DB clients, or provider SDKs); `@temporalio/worker` native binaries stay out of Backstage HTTP control-plane packages, and lockfile/CI enforces single-version `@temporalio/*` resolution.

Local development has the same process separation. The existing Docker Compose stack runs the standard Temporal container alongside other infrastructure dependencies, and dedicated worker processes connect to it.

The launch topology is fixed, but several contracts must still be defined before passes 02 and 06 can write stable requirements:

1. **What crosses the process boundary.** `.compile()` produces `graphIR` (data) and `handlers` (live closures) (01 §`.compile()`; 02 §Blueprint Split). The control plane needs schemas and IR for validation and the UI. Workers need handler code. Discovery doesn't say how each process obtains its half, or how the two halves are kept consistent.
2. **Which code version runs a run.** RFC-002 §2.1 moves all author code into Activities and requires that **all attempts of one Activity execute the same pinned handler revision** (RFC-002 Q15). Discovery proposes two mechanisms: Worker Versioning / Build-ID routing (02 §Worker-Fleet Deployment Lifecycle) and version-suffixed task queues (02 §Headless Worker Deployment Topology). It chooses neither.
3. **How worker context is built without Backstage DI.** Dedicated workers can't use `coreServices` (02 §Out-of-Process Activity Context Hydration). Discovery also proposes worker-to-control-plane callbacks for permissions and profile lookup (06 §Internal Backstage Policy Evaluation Bridge for Remote Workers; 06 §Ingress Principal Extraction & Internal Identity Resolution Endpoint).
4. **How capacity, drain, and fleet health work within the dedicated-worker topology** (`3.2.PL-13`, `3.2.PL-16`, `3.6.PL-09.1`, `3.7.PL-11`).

These choices change deployment artifacts, scaling signals, failure blast radius, and the upgrade story required by CD-15. They are expensive to reverse after passes 02 and 06 build on them.

### 1.2 Contradictions and gaps in discovery

| # | Contradiction or gap | Where |
| :-- | :-- | :-- |
| T1 | **Resolved by SD-02:** the historical embedded-worker alternative is rejected; dedicated out-of-process workers are required in every environment | 02 §Temporal Worker Deployment Topologies: Dedicated Worker Pools Only; 06 §Control-Plane Isolation & Dedicated Worker Configuration; 02 §Standalone Temporal Worker Microservice; 06 §Headless Control-Plane vs. Worker Pod Separation |
| T2 | **Resolved by SD-02:** both an embedded *worker* and a bundled single-process SQLite-backed Temporal *server* are rejected. Docker Compose Temporal is an external development service. | RELEASE-SCOPE §5 resolved SD-02; §6 resolved CF-01 |
| T3 | **Resolved by SD-02:** the live in-memory handler-registry path is rejected. Every environment uses the dedicated worker artifact path. | 02 §Temporal Worker Deployment Topologies: Dedicated Worker Pools Only |
| T4 | Backstage pods "register only workflow metadata and input/output schemas" via `agentWorkflowExtensionPointRef`. But the extension point's proposed signature takes a full `WorkflowBuilder`, and importing a workflow module also imports its handlers and their dependencies. That breaks "never import the worker bundle into the Backstage server bundle." **WB30:** the `workflow` entrypoint is sandbox-safe (zero Node I/O, secret resolvers, DB clients, or provider SDKs), so the extension point carries only data manifests. | 06 §Control-Plane Isolation; 06 §Canonical Plugin & Module Topology vs. 02 §Standalone Temporal Worker Microservice (Decouple Backend Client) |
| T5 | Build-ID Worker Versioning vs. `-v{version}` task-queue suffixes for rollout isolation | 02 §Worker-Fleet Deployment Lifecycle (P16) vs. 02 §Headless Worker Deployment Topology |
| T6 | Workers have "zero inbound ports", but they also need `/healthz` for liveness eviction and metrics scraping | 02 §Temporal Worker Deployment Topologies: Dedicated Worker Pools Only; 07 §Outbound-Only Worker Perimeter Isolation vs. 01 §`ctx.health.flagLivenessFailure` |
| T7 | **Resolved by SD-02:** `flagLivenessFailure()` can target only a dedicated worker container, never the Backstage backend | 01 §`ctx.health.flagLivenessFailure`; 02 §Preventing Poison-Pill Pod Eviction Storms |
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
| RFC-001 §2.2 / [ADR-019](../adr/ADR-019-portable-core-and-controlled-middleware.md) (`Accepted`) | Zones A–D. The Backstage backend and each worker process are separate **composition roots** (Zone D) that bind the same Zone A ports. |
| RFC-002 §2.1 (Accepted) | Only platform interpreter code runs in the workflow isolate. The Graph IR is pinned at run start and never re-read live during replay. All attempts of an Activity run the same handler revision. |

RFC-001 is `Accepted → ADR-019` ([ADR-019](../adr/ADR-019-portable-core-and-controlled-middleware.md)). This RFC builds on its proposals. If it changes, §2.3 and §2.5 must be re-checked.

### 1.4 Scope

**In scope:**

1. Process roles: control plane, worker, and the Temporal service. Where each may run.
2. The artifact split: what the control plane receives (data) vs. what workers receive (code), and how they stay consistent.
3. How a run is bound to a definition revision and a code version, from start through retries, suspension, and upgrade.
4. How workers build step context without Backstage DI, and which channels may connect workers to the control plane.
5. The task-queue taxonomy and where capacity limits apply.
6. The dedicated-only worker prohibition and local-development Docker Compose parity fixed by SD-02.
7. Startup, drain, and shutdown behavior for dedicated worker pools.
8. The data sources for fleet health.

**Out of scope (consumed from other decisions):**

| Topic | Owner |
| :-- | :-- |
| Launch topology | **Resolved by SD-02:** dedicated out-of-process workers and an external Temporal service only. This RFC implements that fixed boundary and does not reopen it. |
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

> The process topology in §2.1 and §2.8 is fixed by resolved SD-02. The remaining contracts in this section are **proposals** for review, not approved decisions.

### 2.1 Three separate axes

SD-02 and CF-01 combined three questions. SD-02 now fixes all three launch boundaries:

| Axis | Question | Locked boundary |
| :-- | :-- | :-- |
| **A. Temporal service placement** | Where does the Temporal *server* run? | **Always outside the Backstage runtime.** Production uses an operator-managed external Temporal cluster or Temporal Cloud. Local development uses the standard Temporal container in the existing Docker Compose stack. A lightweight SQLite-backed Temporal server is never bundled inside or alongside Backstage. See Decision D. |
| **B. Worker process placement** | Does the Temporal *worker* run in its own process or inside the Backstage backend? | **Dedicated out-of-process worker pools in every environment.** No co-located worker, development exception, or low-volume production exception. See Decision A and §2.8. |
| **C. Control-plane role** | What does the Backstage backend do? | **Temporal client and event-streaming control plane only.** It starts, signals, queries, and controls workflows and streams run events. It never hosts a worker or executes workflow or Activity code. |

### 2.2 Process roles and composition roots

```mermaid
flowchart LR
    Client["Browser / API client"]
    subgraph CP["Backstage backend — composition root: control plane"]
        Ingress["httpAuth → PermissionsService → admission<br/>→ Revision Catalog → advisory input validation"]
        TC["@temporalio/client<br/>start · signal · update · query · cancel<br/>(shared NativeConnection/TLS contract, WB39)"]
        SSE["SSE endpoints"]
        Internal["Internal service API<br/>(worker callbacks; auth per BD-05)"]
    end
    Temporal[("Temporal service<br/>external; never inside Backstage")]
    subgraph W["Worker — composition root: worker<br/>Deployment Version = {deploymentName, buildId}"]
        Bundle["Prebuilt interpreter bundle<br/>+ bundled DefinitionManifests (no author code)"]
        Handlers["Handler registry (author code)<br/>+ Zone A ports bound to adapters"]
        Health["Pod-local health / metrics only"]
    end
    Events[["Event transport (ADR-010 / RFC-006)"]]
    Deps["Model providers · capability targets<br/>stores · OTel collector"]

    Client --> Ingress --> TC --> Temporal
    W -- "outbound gRPC polling" --> Temporal
    Handlers -- "outbound only" --> Deps
    Handlers -- "outbound only" --> Internal
    Handlers --> Events --> SSE --> Client
```

| Role | Runs | Must not |
| :-- | :-- | :-- |
| **Control plane** (Backstage backend) | Authentication, authorization, admission, input validation against manifest JSON Schema, Temporal client commands, SSE, operator APIs, the internal service API for workers, and the Revision Catalog | Import handler code. Host a Temporal worker. Execute workflows, steps, or Activities. Hold driver/provider credentials needed only by workers. Depend on a worker being reachable. |
| **Worker** | The interpreter workflow (from a prebuilt bundle) and all Activities. Builds `StepExecutionContext` from its own composition root. | Accept public ingress. Use Backstage `coreServices` from handlers. Read live definitions from the control plane during replay. |
| **Temporal service** | Durable history, task queues, timers, schedules, and version routing | Run inside the Backstage process (Axis A) |

### 2.3 Artifact split: data to the control plane, code to workers (`3.1.PL-01`, T3, T4)

`.compile()` already yields `graphIR` and `handlers` (01 §`.compile()`). This RFC proposes that the **build**, not the running control plane, separates them into two artifacts:

1. **`DefinitionManifest` (data):** A deterministic JSON projection produced at build time from each compiled blueprint. It contains the Graph IR, JSON Schema projections of input/output, UI metadata, the RFC-001 extension manifest, and required capabilities. CI validates it with the pure `.compile()` topology checks.
2. **Worker artifact (code):** One immutable build that contains:
   - the platform interpreter workflow bundle, built ahead of time (for example with `bundleWorkflowCode`), that embeds the `DefinitionManifest`s it serves (data only, no author closures; RFC-002 §2.1). **WB30 (additive):** the bundle is produced solely from the dedicated sandbox-safe `workflow` entrypoint, and worker builds are gated by a bundle smoke test executing `activityInfo()` before promotion; single-version `@temporalio/*` resolution is enforced in lockfile/CI so duplicate copies cannot drift.
   - the handler registry for exactly those manifests;
   - the worker composition root.

**Consequences:**

- **The control plane never imports handler code** (resolves T4). It receives manifests, not `WorkflowBuilder` instances. Option B2 keeps `agentWorkflowExtensionPointRef` as a *manifest* registration path. B1, the recommended option, removes the need for it (Q4). **WB30 (additive):** `@temporalio/worker` native binaries are never present in Backstage HTTP control-plane packages; only the `@temporalio/client` and data manifests cross into the control plane, at a single `@temporalio/*` version. **Shared Temporal connection/TLS validator (WB39, additive):** one validated Temporal connection/TLS/mTLS/namespace configuration contract is consumed by both `@temporalio/client` (control plane) and `@temporalio/worker` (`NativeConnection`, workers). Boot fails on contradictory or incomplete TLS settings (address, TLS certificates, mTLS identity, namespace); failed connection attempts are closed cleanly; silent TLS downgrade to plaintext is prohibited; and the verification suite exercises real TLS/mTLS handshakes across both transports.
- **One path in every environment** (resolves T3). Every dedicated worker loads the same worker artifact through the same bootstrap, including local development. Backstage never reads a live in-memory handler registry populated by Backstage modules.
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

1. **Default:** Keep each deployment version polling until Temporal reports it drained. Old versions may scale down to a minimal poller floor of `1` poller replica per required queue class while `drainageStatus !== 'DRAINED'`. The default version retention ceiling is `maxSuspensionTtl + 5d` (default `35 days` given the `30-day` human-suspension TTL in `3.2.PL-03` / `3.2.PL-17`, configurable up to `95 days`). At the ceiling, fire an operator alert for explicit audited per-run choice (`extend`, `.configureVersion` migrate per ADR-017, or audited terminate — never silent re-routing).
2. **Upgrade on `continueAsNew`:** At safe points (for example, history-size rollovers already required by 02 §Temporal Production Safeguards), the interpreter may continue-as-new onto the Current version. It may do so only if the Current version serves the **same** `(revision, handlersDigest)`. Moving a run to a *different* revision is a mid-flight migration (`.configureVersion`, resolved SD-15 / ADR-017), not a deployment concern.
3. **Retention ceiling:** If a version must be retired before it drains, an operator action lists its open runs and chooses, per run, between waiting, terminating with an audited reason, or migrating (resolved SD-15 / ADR-017 ships). Nothing is silently re-routed (Q7).
4. **Interpreter fixes:** Platform interpreter changes still use `patched` / `getVersion` (RFC-002 §2.7), so that an upgrade-on-continue-as-new and any future Auto-Upgrade adoption stay replay-safe.

**Maturity check:** Worker Versioning requires recent SDK and server versions (TypeScript SDK 1.12+ per the Temporal docs). The launch Temporal server, Temporal Cloud, and TypeScript SDK must support the APIs used here. A spike must confirm this before acceptance (Q8). If it can't, use Option C2 (version-suffixed queues) with the same V1/V2 invariants.

### 2.6 Worker context hydration (`3.2.PL-01`)

Context crosses the boundary as **serializable references only** (CD-08). It's rebuilt per Activity attempt from the worker's own composition root:

1. **Run envelope:** The interpreter receives a `RunEnvelope` in its start args (durable, replay-visible). An infrastructure interceptor (RFC-001 Lane 3) propagates the envelope's identity references and `traceparent` to Activities through Temporal headers. Under ADR-001 and RFC-201, the verified `tenantId` is also attached as an indexed Temporal search attribute and a derived context header for admission quotas, rate limiting, and provider/driver routing. These are non-secret claims, not authorization proof. **BD-05 owns the remaining identity fields**; this RFC defines only the slot and the rule that it holds opaque references.
2. **Port bindings:** The worker composition root binds RFC-001 Zone A ports (`ModelExecutor`, `CapabilityGateway`, memory, stores, `ArtifactSink`, logger) to adapters at boot. Configuration is validated at boot (CD-14). Secrets are environment-injected (07 §Environment-Driven Credentials Policy).
3. **Per-attempt context:** `executeStepActivity` resolves the handler by `(definitionRef, handlersDigest, nodeId)`, builds a tenant-scoped `StepExecutionContext` from (1) and (2), and binds per-attempt authority through the Token Broker (BD-05). Short-lived tokens are minted inside the attempt and discarded with it (02 §Out-of-Process Worker Reconciliation for `ctx.auth.getPluginRequestToken()`).
4. **No Backstage DI in handlers.** Every worker is out of process and binds the same ports through its own composition root. Backstage-provided resources are never shared through an embedded worker path; any shared infrastructure is accessed through the same explicit adapter contracts.

### 2.7 Channels between processes

| Channel | Direction | Allowed for | Rule |
| :-- | :-- | :-- | :-- |
| **Temporal** | Control plane → Temporal ← worker | All run commands: start, signal, update, query, cancel, terminate | The **only** command path. The control plane never calls a worker directly. Workers never receive inbound calls. |
| **Internal service API** | Worker → control plane | Manifest registration (§2.4); bridges that discovery proposes for permission evaluation and profile lookup (06 §Internal Backstage Policy Evaluation Bridge; 06 §Ingress Principal Extraction) | Called **only from Activities**, never from workflow code. Service-authenticated and tenant-scoped (mechanism: BD-05). Fail closed. Control-plane unavailability maps to a retryable dependency disposition (RFC-002 §2.3), never to "allow". Whether each bridge exists at all is decided by BD-05 / SD-13. |
| **Event transport** | Worker → transport → control plane SSE | Run events and stream chunks | Must be cross-process (resolves T8). Schema, cursors, and backend belong to BD-06. Event delivery never gates run progress. |
| **Shared stores** | Both | Run projections, artifacts, audit, ledger | Placement and authority: BD-02. Neither side relies on in-memory state that the other wrote. |
| **Telemetry** | Both → OTel collector | Traces, metrics, logs | CD-09. Each composition root installs the OTel SDK once (RFC-001 §2.5). |
| **Health/metrics endpoint** | Pod-local → kubelet / scraper | Liveness, readiness, metrics | Cluster-internal only, with no public ingress and no run commands (resolves T6). |

**Prohibited:** a process-local event emitter shared between worker and SSE; handlers reaching Backstage services through module globals; any worker module or workflow/Activity execution path inside the Backstage backend; a local-development fallback that bypasses the external Temporal service.

### 2.8 Dedicated-only topology and local-development parity (resolved SD-02)

The launch topology has no embedded or co-located alternative:

1. **Backstage is client-only.** The Backstage backend has no Temporal worker module and executes no workflow or Activity code. It starts, signals, queries, and controls workflows through Temporal and streams run events over the cross-process event transport.
2. **Workers are always out of process.** Dedicated worker pools use the artifact and bootstrap in §2.3, register through the internal API contract, and poll the external Temporal service under their own `WorkerDeploymentIdentity`.
3. **Temporal is always external.** Production uses an operator-managed Temporal cluster or Temporal Cloud. Local development uses the standard Temporal container in the existing Docker Compose stack alongside other infrastructure dependencies.
4. **Local development preserves parity.** Separate dedicated worker processes connect to the Docker Compose Temporal service. There is no `worker.mode` / `worker.embedded` switch, profile-gated co-location, or alternate in-memory handler-registry path.
5. **Embedded Temporal is an explicit non-goal.** A lightweight, single-process, SQLite-backed Temporal server must not be bundled inside or alongside the Backstage runtime for local development or low-volume production. Docker Compose Temporal is an external container and is not embedded mode.
6. **Failure isolation is unconditional.** Worker crashes, resource exhaustion, credentials, drains, and liveness eviction remain outside the Backstage failure and security domains in every environment.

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

| Phase | Dedicated worker pool |
| :-- | :-- |
| **Startup** | Validate config → install OTel and Temporal `Runtime` in the worker composition root → bind ports → verify manifest digests → register with catalog → start polling the external Temporal service → readiness `ready`. Backstage starts independently as a client-only control plane. **WB30 (additive):** boot also runs the `activityInfo()` bundle smoke test and single-version `@temporalio/*` lockfile check, failing readiness on failure. |
| **Drain** (`SIGTERM` / rollout) | Readiness flips → `worker.shutdown()` stops polling → in-flight Activities get a bounded grace period, heartbeat, and run `ctx.lifecycle` shutdown hooks (02 §Worker Graceful Shutdown) → flush telemetry → exit. `workerShutdownGracePeriodMs` MUST be strictly less than the container orchestrator's pod termination grace period by an explicit safety buffer (default `25s` worker drain grace inside a `30s` Kubernetes `terminationGracePeriodSeconds`, configurable per pool for long-running Activities). |
| **Abandoned work** | Heartbeat and `scheduleToClose` timeouts return work to Temporal. Recovery semantics belong to RFC-002 and pass 02. Topology guarantees that a worker death never needs a control-plane action to resume pinned runs while the version still has pollers. **WB25 (additive):** timeouts resolve from the frozen, boot-validated Activity profile (full suite, `02:211`); long Activities heartbeat and honor cooperative cancellation and emit the sanitized `(occurrenceId, safeDisplayLabel)` `summary` (02:1388). |
| **Version retirement** | See §2.5 (drain status, retention ceiling, audited operator action). |

### 2.11 Fleet observability (`3.6.PL-09.1`, `3.7.PL-11`)

- **Sources of truth:** Temporal APIs (task-queue and Worker Deployment description, version drainage status, visibility queries for stalled runs) plus OTel metrics from workers. The control plane **never** probes workers directly. They have no inbound API.
- **Mandatory resource attributes** on worker telemetry: `service.name`, deployment name, build ID, task-queue class, and pod pool. Worker mode is not a variable: SD-02 fixes it to `dedicated`. These attributes make the metrics in 07 §Worker-Fleet Telemetry sliceable by version and queue. 07 owns the metric standard.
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

### Decision A — Worker process placement (CF-01; resolved by SD-02)

> **Locked resolution:** Option A2 is selected. Dedicated out-of-process worker pools are required in every environment, including local development. Options A1 and A3 are rejected and retained only to document the trade-offs; neither is a supported fallback.

#### Option A1: Dedicated in production; co-located only for development, test, and evaluation profiles (Rejected by SD-02)

- **Pros:**
  - Production gets the isolation discovery argues for: independent scaling on queue backlog, worker OOMs or CPU spikes never degrade the Catalog or TechDocs, outbound-only worker perimeter, and driver credentials kept out of Backstage.
  - Low-friction local development and Backstage-only evaluation installs are preserved.
  - A shared artifact and bootstrap could have limited divergence between co-located and dedicated execution.
- **Cons / Risks:**
  - A second topology would double part of the CI matrix.
  - The convenience is modest: a Temporal service is still a separate process (Axis A), so co-location saves only one process.
  - The profile gate must be robust, or "dev-only" leaks into production.

#### Option A2: Dedicated only, everywhere (Selected by SD-02)

- **Pros:**
  - One topology and no co-location rules.
  - Matches 02 §Standalone Temporal Worker Microservice literally.
  - Development behaves like production.
- **Cons / Risks:**
  - Local development and demos need a second process (one more script or compose service).
  - Small evaluation installs need container orchestration on day one.

#### Option A3: Co-located also allowed for low-volume production (Rejected by SD-02)

- **Pros:**
  - Cheapest small deployments, closest to the historical embedded-worker discovery proposal.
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

### Decision D — Temporal service for development (Axis A, T2; resolved by SD-02)

#### Option D1: External service (Docker Compose locally, external cluster or Cloud in production) (Selected by SD-02)

- **Locked behavior:** Local development uses the standard Temporal container in the existing Docker Compose stack alongside other infrastructure dependencies. Dedicated worker processes and the Backstage client connect to that service exactly as they connect to an external cluster in production.
- **Pros:**
  - The same client and worker code and the same process separation in every environment.
  - The standard Temporal container is an external service with an independently managed lifecycle.
  - No server code enters the Backstage dependency tree or runtime.
- **Cons / Risks:**
  - Local development requires the Docker Compose infrastructure and separate worker processes.

#### Option D2: Bundle a lightweight SQLite-backed Temporal server inside or alongside the Backstage runtime (Rejected by SD-02; explicit non-goal)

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
| Worker pod crash / OOM | In-flight Activities time out by heartbeat or `startToClose` and retry on another pod of the **same version** (RFC-002 dispositions). The client-only Backstage control plane and other worker pods are unaffected. **WB25 (additive):** timeout source is the frozen boot-validated Activity profile (02:211, RFC-002:189); worker builds are gated by the WB30 bundle smoke test executing `activityInfo()`, so a profile/bundle regression never reaches rollout. |
| Control plane down | Running workflows continue. Starts, signals, and SSE are unavailable. Activities that need the internal service API get a retryable dependency failure, or suspend per RFC-002, never fail open. |
| Temporal unavailable | Starts return `503` with a structured error (OWN-10). There's no local fallback execution path in the control plane. Workers retry polling. |
| Version skew during rollout | New runs go to the Current version. Pinned runs stay on their version. The catalog refuses revisions with no Current/Ramping server. |
| Misrouted handler Activity (queue missing from a version) | V2 rejects it non-retryably with an operator alert. V1 is checked at deploy time (Q12). |
| Revision retired with open runs | Blocked by default. An audited operator action is required (§2.5). |
| Poison-pill step | Quarantine first, then recycle the affected dedicated worker pod. Never recycle Backstage or create an eviction storm (02 §Preventing Poison-Pill Pod Eviction Storms). |
| Event transport down | Runs progress. Events are delayed or replayed per BD-06. |
| Manifest/handler mismatch at boot | The worker fails boot (CD-14) and never polls. |

### 4.2 Determinism and replay

- The workflow bundle is prebuilt per build ID and contains no author code (RFC-002 §2.1). Replay CI (`3.2.PL-14`) runs archived histories **against each build that will serve them**, including the upgrade-on-continue-as-new path.
- Bundled manifests are static data in a pinned version, so loading IR by `definitionRef` is deterministic. **This holds only under Pinned behavior.** If C3 (Auto-Upgrade) were ever adopted, IR loading must switch to by-value (B3) or a recorded Activity result.

### 4.3 Security

- **Credentials:** Worker secrets are environment-injected per dedicated pod pool. The client-only control plane holds no model-provider or driver credentials it doesn't use itself. Only opaque references cross Temporal (CD-08). Per-attempt authority comes from BD-05.
- **Network:** Workers are outbound-only, inside the private perimeter (07 §Outbound-Only Worker Perimeter Isolation). The health/metrics endpoint is cluster-internal.
- **Internal service API:** This is a new privileged surface. It needs service authentication, tenant scoping, rate limits, and audit. Its callers are workers only (BD-05). A compromised worker could call it, so each endpoint authorizes the *run's* principal and tenant, not the worker's identity alone.
- **Least privilege by pool:** Pools that serve different queue classes can receive different credential sets, for example a reasoning pool with no SCM write credentials. This is a deployment recommendation now. It becomes mandatory if SD-11 adopts a sandbox class.
- **Process isolation:** SD-02 prohibits co-located workers, so worker credentials and execution failures never widen the Backstage process's blast radius.

### 4.4 Operational cost and observability

- **Cost:** Old versions are retained until drained. The mitigation is minimal pollers for draining versions plus the retention ceiling (Q7).
- **Scaling signals:** Schedule-to-start lag and backlog per queue class, with CPU/memory as secondary signals (02 §Headless Worker Deployment Topology). The replica numbers in discovery are examples.
- **Telemetry:** The resource attributes in §2.11 are mandatory. Telemetry failure never affects run outcome (RFC-001).

## 5. Open Questions & Resolution Checklist

- [x] **Q1 — SD-02 wording (PO):** Resolved. Worker placement and Temporal service bundling are both fixed: dedicated out-of-process workers and an external Temporal service only; no server is bundled inside or alongside Backstage.
- [x] **Q2 — SD-02 answer (PO):** Resolved as A2, dedicated only everywhere. A1 and A3 are rejected.
- [x] **Q3 — Single-node evaluation installs:** Resolved by A2. Evaluation installs use separate dedicated worker processes and an external Temporal service; co-location is not permitted. SD-07 (resolved — zero bundled vendor drivers; §9 `OOS-14`) owns the required fixtures via synthetic/in-memory fake drivers + the `3.7.PL-15` contract test suite, with concrete vendor fixtures in the separate `foundry` repository.
- [x] **Q4 — Extension point fate:** Retire `agentWorkflowExtensionPointRef` (full **Option B1**); Backstage discovers runnable definitions exclusively via the Revision Catalog fed by `DefinitionManifest` registration, keeping the fixed Backstage extension-point set (`CD-13`) strictly to `runtimeStoreExtensionPoint` and `AuditLogSink` (`ADR-019` / `3.6.PL-12`).
- [x] **Q5 — Revision identity (with `3.1.PL-05`, SD-19):** **Resolved by [ADR-018](../adr/ADR-018-public-stable-surfaces-and-upgrade-evidence-bar.md):** canonical identity is `(definitionId, manifestDigest, handlersDigest)`; `handlersDigest` hashes the compiled worker handler bundle (bundle digest) and is part of the revision identity.
- [x] **Q6 — Catalog feed:** Mandatory idempotent worker boot registration (`POST /internal/v1/revisions/register`) + optional CI/GitOps pre-publish to the same idempotent endpoint, persisted in PostgreSQL (`RevisionCatalogStore`, `NOT NULL` tenant/org scope per `ADR-001`), with `POST /runs` servability gated on Temporal's live Worker Deployment API showing at least one `Current` or `Ramping` deployment version serving that `(revision, handlersDigest)`.
- [x] **Q7 — Version retention ceiling:** `1` minimal poller replica per required queue class while draining; default retention ceiling = `maxSuspensionTtl + 5d` (`35 days` default); at ceiling, fire an operator alert and present explicit audited per-run choices in `3.6.PL-09.1` (extend retention, migrate via `.configureVersion` per `ADR-017`, or terminate with an audited reason in `AuditLogSink`)—never silent re-routing.
- [x] **Q8 — Worker Versioning readiness:** Adopt **Option C1** (`WorkerDeployment` + `VersioningBehavior.PINNED`, Temporal Server `>= 1.29.1`, Temporal Cloud, and `@temporalio/worker` `>= 1.12.0`) gated on a required pre-GA verification spike; retain **Option C2** (version-suffixed task queues `…-v{buildId}`) solely as the documented fallback for legacy self-hosted Temporal servers `< 1.29.1`, preserving identical Invariants V1 and V2.
- [x] **Q9 — Co-located resource reuse:** Closed by SD-02. There is no co-located worker, so all workers open or access resources through their own out-of-process composition root and explicit adapters.
- [x] **Q10 — Per-provider queues at launch:** Adopt `act.provider.<instance>` as an opt-in per-connector queue routing class at launch (defaulting to `act.capability` when no per-provider instance override is configured), isolating rate-limited upstream connectors (`ADR-014`).
- [x] **Q11 — Co-located startup coupling:** Closed by SD-02. Backstage and workers have independent process lifecycles; no co-located worker can affect Backstage boot. Worker configuration still fails that worker's boot under CD-14.
- [x] **Q12 — Enforcing V1:** Dual-gate enforcement: (1) CI manifest validation verifying every queue class referenced by `DefinitionManifest` steps is declared in the worker deployment manifest, plus (2) pre-promotion `DescribeWorkerDeploymentVersion` poller verification confirming active pollers on every required queue before setting `Current` or `Ramping`, backed by (3) runtime V2 `handlersDigest` rejection (`revision_unavailable`).
- [x] **Q13 — Internal service API scope (BD-05 / SD-13):** Closed 3-endpoint V1 surface (`/internal/v1/revisions/register`, `/internal/v1/authorize/evaluate`, `/internal/v1/tokens/exchange`), called only from Activities, authenticated via workload mTLS or short-lived signed service JWT + verified `(tenantId, runId)` envelope (`ADR-015` / `RFC-201`), fail-closed (`503` retryable dependency failure on control-plane outage).
- [x] **Q14 — Worker configuration source:** Standalone typed `WorkerRuntimeConfig` validated at worker boot (`CD-14`) without `@backstage/config-loader`, sharing the unified Temporal Connection/TLS/mTLS validator (`WB39`) and store/OTel schema contracts with the Backstage control plane.

## 6. Subsystem Responsibility & Target REQ Mapping

To be finalized once the RFC converges. All REQ IDs are `TBD` until the SUBSYSTEM passes assign them.

| Subsystem | Canonical Responsibility | Target REQ Block / IDs |
| :-------- | :----------------------- | :--------------------- |
| `01 workflow-authoring-sdk` | `.compile()` output split into a deterministic `DefinitionManifest` and a handler registry; manifest schema and digest inputs (with `3.1.PL-05`); build-time manifest validation. | `REQ-1xx` (TBD) |
| `02 durable-execution-engine` | Process roles; dedicated worker composition root and bootstrap; Pinned version routing and invariants V1/V2; IR loading by `definitionRef`; upgrade-on-continue-as-new; task-queue taxonomy and per-queue capacity; drain/shutdown lifecycle; Docker Compose development parity. | `REQ-2xx` (TBD) |
| `06 backstage-control-plane` | Client-only control plane with no worker module or execution path; Revision Catalog and servability check; advisory input validation; internal service API surface (contracts from BD-05); cross-process event streaming; fleet-health operator API and dashboard data sources. | `REQ-6xx` (TBD) |
| `07 nfrs-security-observability` | Mandatory worker telemetry resource attributes; fleet metrics and alerts standard; outbound-only perimeter and pod-local health endpoint rule; dedicated-worker failure/security isolation and local/production topology conformance. | `REQ-0xx` (TBD) |
| `04 tool-and-capability-registry` *(consumer)* | Capability adapters bound in the worker composition root; least-privilege credential sets per pool. | `REQ-4xx` (TBD) |
| `05 context-memory-and-rag` *(consumer)* | Store adapters bound identically in worker and control-plane roots; catalog storage per BD-02. | `REQ-5xx` (TBD) |

**Capability-map responsibilities:**

| ID | This RFC | Relies on |
| :-- | :-- | :-- |
| `3.1.PL-01` | **Constrains**: `.compile()` output must be splittable into a data-only manifest and a handler registry | Primitive set and topology validation (01); router placement (RFC-002) |
| `3.2.PL-01` | **Owns** where the interpreter and Activities run, version routing, and IR loading | Determinism boundary (RFC-002) |
| `3.2.PL-13` | **Owns** drain/shutdown for dedicated worker pools and version retirement | Recovery semantics and dispositions (RFC-002) |
| `3.2.PL-16` | **Owns** the queue taxonomy and per-queue capacity placement. **Constrains** where tenant admission is enforced. | Tenant meaning from ADR-001; admission thresholds/counter semantics from pass 02; counter store from BD-02 |
| `3.2.UR-01` | **Records the resolved worker-topology half:** dedicated out-of-process workers and external Temporal only (SD-02) | Checkpoint authority half remains with BD-02 |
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
- SD-15 (resolved / ADR-017): mid-flight migration between revisions
- SD-19 (resolved → [ADR-018](../adr/ADR-018-public-stable-surfaces-and-upgrade-evidence-bar.md)): `DefinitionManifest`/`graphIR` are Tier 2 `v1.0.0` versioned artifacts (`irVersion: 1`, `manifestVersion: 1`); `RunEnvelope` is `@internal`
- `3.1.PL-05`: revision identity algorithm

## 7. Sources

- `docs/discovery/01-workflow-authoring-sdk.md` — §Three-Tier Monorepo Package Split for Worker Portability; §`.compile()` — Static Topology Verification & Sealed Blueprint Finalizer; §`ctx.health.flagLivenessFailure(reason)` — Worker Container Eviction Escape Hatch
- `docs/discovery/02-durable-execution-engine.md` — §Worker-Fleet Deployment Lifecycle, Queue Capacity & Abandoned-Run Recovery (P16); §Standalone Temporal Worker Microservice & Determinism Boundary; §Pull-Based Worker Polling & Temporal Scheduling Primitive Selection; §Per-Provider Task Queues, `awaitOperation` Hybrid Wait & Claim-Check Payloads; §Isolated Sandbox Worker Fleet & Split Untrusted/Trusted Execution (queue reservation only); §Hybrid Cloud/Local Routing via User-Scoped Temporal Task Queues (exclusion only); §Temporal Worker Memory & Concurrency Governance; §Temporal Worker Deployment Topologies: Dedicated Worker Pools Only; §Decoupled Worker Interceptors: Context Propagation, Logging & OpenTelemetry; §Out-of-Process Activity Context Hydration & Serialization Boundary; §Blueprint Split Across Control Plane & Temporal Workers (`graphIR` vs. `handlers`); §Out-of-Process Worker Reconciliation for `ctx.auth.getPluginRequestToken()`; §Preventing Poison-Pill Pod Eviction Storms on `flagLivenessFailure()`; §Worker Graceful Shutdown & Cancellation Signal Wiring for `ctx.lifecycle`; §Headless Worker Deployment Topology & Version-Isolated Task Queues
- `docs/discovery/06-backstage-control-plane.md` — §Operator Fleet Health & Administrative Recovery Controls (P16); §Stateless `BackstageTemporalBridge` & Commercial Licensing Posture; §Lightweight Backstage `@temporalio/client` Gateway Configuration; §Backstage Extension Point Packaging (`-node` + `createBackendModule`) & Hardened `/execute` Flow; §Control-Plane Isolation & Dedicated Worker Configuration; §Internal Backstage Policy Evaluation Bridge for Remote Workers; §Ingress Principal Extraction & Internal Identity Resolution Endpoint; §Real-Time SSE Event Broker & Pre-Wire Egress Pipeline (reconciliation note 2); §Headless Control-Plane vs. Worker Pod Separation
- `docs/discovery/07-nfrs-security-observability.md` — §Worker-Fleet Telemetry, Saturation Alerts & Recovery Runbooks (P16); §Environment-Driven Credentials Policy & Pluggable Envelope Encryption; §Boot-First Worker OTel Instrumentation & Container Hardening; §Outbound-Only Worker Perimeter Isolation
- `docs/incoming/ANALYSIS_ANYTHING_LLM.md` — §11 Deployment and coordination (corroborating: a shared SQL database doesn't coordinate in-process work; test mixed-version rollout and worker failure)
- `docs/requirements/RELEASE-SCOPE.md` — §2 (CD-03, CD-04, CD-05, CD-07, CD-08, CD-09, CD-13, CD-14, CD-15); `3.1.PL-01`, `3.1.PL-05`, `3.2.PL-01`, `3.2.PL-13`, `3.2.PL-16`, `3.2.UR-01`, `3.6.PL-01`, `3.6.PL-09.1`, `3.7.PL-11`; §5 resolved SD-01, SD-02, SD-15 (ADR-017), and SD-19 (ADR-018); SD-10/SD-11 also resolved (ADR-005/ADR-011); §6 resolved CF-01; §7 BD-02, BD-04, BD-05, BD-06
- `docs/adr/ADR-001-single-organization-tenancy.md` — accepted tenant meaning, propagation, and administrative-boundary isolation
- `docs/rfc/RFC-001-portable-core-and-middleware.md` — §2.2 zones; §2.5 composition roots and OTel; §2.6 workers bind the same ports
- `docs/rfc/RFC-002-determinism-retries-and-resilience.md` — §2.1 determinism boundary and pinned IR; Q5 (per-provider queues); Q15 (revision pinning per attempt)
- Temporal documentation — [Worker Versioning](https://docs.temporal.io/production-deployment/worker-deployments/worker-versioning); [`VersioningBehavior` (TypeScript SDK)](https://typescript.temporal.io/api/enums/proto.temporal.api.enums.v1.VersioningBehavior)

## Resolution Notes

- **SD-02 is resolved directly in RELEASE-SCOPE; no ADR was created.** CF-01 is closed in favor of dedicated out-of-process workers only. Option A2 and Option D1 are selected; A1, A3, and D2 are rejected and are not fallback paths.
- **Canonical topology:** The Backstage backend is a Temporal client and event-streaming control plane only. Dedicated out-of-process worker pools execute all workflows and Activities against an external Temporal service.
- **Local development parity:** The existing Docker Compose stack runs the standard Temporal container alongside other infrastructure dependencies, with separate dedicated worker processes. The former Temporal CLI dev-server proposal and all embedded/co-located alternatives were removed from the active architecture.
- **Resolved checklist items:** Q1, Q2, Q3, Q9, and Q11 are closed by SD-02. Q8's possible C2 fallback concerns only version-suffixed task queues if Worker Versioning is unavailable; it does not permit embedded execution or a bundled Temporal server.
- **SD-19 / CD-15 resolved (2026-12-04) → [ADR-018](../adr/ADR-018-public-stable-surfaces-and-upgrade-evidence-bar.md):** Q5 closed; Tier 2 revision identity `(definitionId, manifestDigest, handlersDigest)` and the CD-15 three-part Upgrade-Evidence Bar are locked.
- **RFC-200 accepted (2026-12-07) → [ADR-020](../adr/ADR-020-control-plane-and-worker-topology.md):** Q1–Q14 all resolved. Q7 retention ceiling fixed at `maxSuspensionTtl + 5d` (`35 days` default, `1` minimal poller replica per required queue class while draining) and §2.10 shutdown grace fixed at `25s < 30s`; Q8 gates GA on the required pre-GA verification spike with Option C2 retained only as the legacy `< 1.29.1` fallback. No `[TBD: threshold]` placeholders remain.

