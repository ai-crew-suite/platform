# `@ai-crew-suite/execution-worker`

> **Architectural Zone:** Zone D (Composition Root — Dedicated Temporal Worker Pool) — `ADR-019` / `ADR-020`
> **Workstream Owner:** W02 (`docs/implementation/02-durable-execution.md`)

`@ai-crew-suite/execution-worker` is the standalone, out-of-process Temporal worker executable for **AI Crew Suite** (`SD-02` / `ADR-020`). It hosts the prebuilt V8-sandbox-safe workflow interpreter bundle, the boot-frozen Activity handler and capability registries, and the worker-side Zone D composition root across all environments (including local development against the external `workbench` Temporal container).

## Local bootstrap

Start the Backstage backend and Token Broker first, then run
`NODE_ENV=development yarn workspace @ai-crew-suite/execution-worker start`.
The worker requires `AI_CREW_SUITE_INTERNAL_SERVICE_TOKEN` to match the backend
and `TOKEN_BROKER_INTERNAL_SERVICE_TOKEN` to match the broker. These values must
be shared with their respective processes, not regenerated per terminal.
Prompt assembly is delegated to the Backstage prompt-context plugin through
`AI_CREW_SUITE_PROMPT_CONTEXT_URL` and authenticated with
`AI_CREW_SUITE_BACKSTAGE_SERVICE_TOKEN`; the worker does not load Catalog or
TechDocs directly.
`AI_CREW_SUITE_TENANT_ID` must match the backend (default `local`).
`TEMPORAL_ADDRESS` defaults to `127.0.0.1:7233` and must be loopback;
`TEMPORAL_NAMESPACE` defaults to `default`. The broker defaults to port `7010`
and can be changed with `TOKEN_BROKER_PORT`. The worker listens for health
checks on `127.0.0.1:7080` by default; `EXECUTION_WORKER_HEALTH_PORT` overrides
that port.

This development-only entrypoint registers the walking-skeleton fixture, not a
general production workload. It uses pinned worker deployment versioning;
starting it does not promote that version to receive new workflows. Trace
export is disabled in this bootstrap until a redacting processor is available.

## Responsibilities

- **Standalone `WorkerRuntimeConfig` & Fail-Fast Boot (`src/main.ts` — `CD-14` / `ADR-020` Q14 / `WB30` / `WB39`):**
  - Validates typed `WorkerRuntimeConfig` from environment/mounted secret files at boot without importing `@backstage/*` or `@backstage/config-loader`.
  - Connects to the external Temporal service using the shared `NativeConnection` / TLS / mTLS / namespace validator (`WB39`), failing boot on invalid/contradictory TLS settings and prohibiting plaintext downgrade.
  - Verifies bundled `DefinitionManifest` digests (`(definitionId, manifestDigest, handlersDigest)`), runs the `activityInfo()` bundle smoke test (`WB30`), and freezes `CapabilityRegistry` and handler maps (`CD-14`) before starting any Temporal pollers.
- **Manifest Registration & Pinned Worker Versioning (`ADR-018` / `ADR-020` Option C1):**
  - Publishes its `{deploymentName, buildId, taskQueues, serves}` `WorkerDeploymentIdentity` and `DefinitionManifest`s idempotently to `POST /internal/v1/revisions/register` on boot.
  - Polls assigned task queues (`interpreter`, `act.reasoning`, `act.capability`, `act.light`, and opt-in `act.provider.<instance>`) under `VersioningBehavior.PINNED`, enforcing Invariant V1 (all required queues polled per serving deployment version) and Invariant V2 (`handlersDigest` verification per Activity attempt).
- **Activity Execution, Lane 1-4 Middleware & B2 Broker Client (`ADR-019` / `ADR-021`):**
  - Hydrates tenant-scoped `StepExecutionContext` per attempt from `RunIdentity` and worker-bound Zone A/C ports (`RunStore`, `SessionStore`, `ArtifactSink`, `AuditLogSink`, `FinOpsLedgerStore`, `ModelExecutor`, `CapabilityGateway`), re-validates authoritative input schemas, and wraps step execution in Lane 1 `.extend({ execution })` hooks inside the Activity attempt (`ADR-019`).
  - Acquires short-lived, destination-bound `SecretEnvelope`s exclusively over RPC from the isolated `B2` Token Broker (`POST /internal/v1/tokens/exchange`), discarding them when the attempt ends.
  - Verifies re-consent before resume through the configured Token Broker `POST /internal/v1/connections/verify-reauth` and Backstage `POST /internal/v1/authorize/evaluate` URLs. The Activity requires the run's pinned account, connector revision, and scopes; missing pins, incomplete consent, and dependency failures never resume execution.
- **OpenTelemetry Bootstrap & Graceful Drain (`src/health.ts` — `ADR-003` / `ADR-008` / `ADR-020` §2.10):**
  - Installs the OTel SDK once at process startup with mandatory `RedactionEngine` span processing and required worker resource attributes (`service.name`, deployment name, build ID, task-queue class, pod pool, `3.7.PL-11`).
  - Exposes a cluster-internal pod-local `/healthz` and `/metrics` endpoint (zero public ingress) and executes bounded graceful shutdown (`workerShutdownGracePeriodMs < terminationGracePeriodSeconds`, default `25s < 30s`) on `SIGTERM`.

## Boundary Rules

Per `SD-02`, `ADR-019`, `ADR-020`, `ADR-021`, and `3.7.PL-17`:

- **Zero Backstage Server Coupling (`SD-02`):** Must **never** import `@backstage/backend-defaults`, `@backstage/backend-plugin-api` `coreServices`, or `@ai-crew-suite/plugin-platform-backend`.
- **No Custody Store or KEK Decrypt Rights (`ADR-021` Q5):** Must **never** import `@ai-crew-suite/storage-postgres/broker`, `@ai-crew-suite/capability-adapter/broker`, or hold OAuth client secrets, user refresh tokens, or KEK decrypt permissions.
- **No Zone D-to-D Imports (`3.7.PL-17`):** Must **never** import directly from `apps/token-broker` (communicates strictly over the authenticated internal HTTP/mTLS API).
- **One Prompt-Context Authority:** Catalog and TechDocs loading, redaction, range/budget enforcement, and provenance persistence are performed only by `@ai-crew-suite/plugin-prompt-context-backend`.
- **Explicit Reauth Endpoints:** `WorkerRuntimeConfig` must provide absolute HTTP(S) `tokenBrokerVerificationUrl` and `authorizationEvaluateUrl` endpoints, plus the internal service token; the worker does not infer either service URL.

## Related Specifications

- **Master Plan:** `docs/implementation/00-IMPLEMENTATION-PLAN.md` (§1, Layer 1, Workstream `W02`, Layer 3 `S2` & `WB18`)
- **Workstream Plan:** `docs/implementation/02-durable-execution.md`
- **Requirements:** `docs/requirements/02-durable-execution-engine.md` (`REQ-200`-`REQ-240`) and `07-nfrs-security-observability.md` (`REQ-002`, `REQ-026`-`REQ-027`, `REQ-031`, `REQ-033`-`REQ-037`, `REQ-039`-`REQ-040`, `REQ-046`, `REQ-050`)
- **ADRs & RFCs:** `ADR-003`, `ADR-008`, `ADR-014`, `ADR-017`, `ADR-018`, `ADR-019`, `ADR-020`, `ADR-021`; `RFC-001`, `RFC-002`, `RFC-005`, `RFC-200`, `RFC-201`
