# ADR-003: OTel GenAI Observability Baseline and Optional Langfuse Exporter Target

- **Status:** Accepted
- **Date:** 2026-12-02
- **Originating Subsystem:** 07 Cross-Cutting (NFRs, Security, Observability & Testing)
- **Impacted Subsystems:** 01 Workflow Authoring SDK, 02 Durable Execution Engine, 03 Agent Reasoning Runtime, 06 Backstage Control Plane, 07 NFRs/Security/Observability
- **Source RFCs:** [RFC-001](../rfc/RFC-001-portable-core-and-middleware.md) (Decision C — Langfuse integration path only; RFC-001 remains `Draft` for the BD-08 portable-core boundary and the BD-11 `.extend()` / `.addInterceptor()` middleware mechanics)
- **Related Candidates:** SD-12 (resolved by this ADR); CF-04 (tracing-hook portion of `3.1.UR-06` resolved by this ADR; the `.extend()` vs. `.addInterceptor()` consolidation remains open under BD-11 / RFC-001)
- **Dependent REQ IDs:** REQ-021–REQ-025, REQ-042, REQ-051, REQ-114, REQ-116, REQ-131, REQ-239, REQ-319–REQ-320, REQ-323, REQ-331, REQ-616, REQ-627
- **Supersedes:** None

## Context

SD-12 asked whether Langfuse is a required launch dependency, an optional integration, or a deferred capability. Discovery notes conflicted in two ways:

1. **CF-04 (tracing-hook portion):** Some notes proposed lifecycle middleware (`.addInterceptor()` / `.extend()`) and a Langfuse "bridge" wired through Vercel AI SDK telemetry hooks (`@langfuse/vercel-ai`), while CD-09, 06 §No Custom APM/Tracing Extension Points, and 07 §OpenTelemetry Standardization forbid bespoke tracing/APM extension points in core packages. The shorthand "tracing-hook ban" risked being read as a ban on lifecycle middleware or custom instrumentation generally, which was never the intent.
2. **Trace correlation assumptions:** 02 §Temporal Trace Correlation and 06 §Backstage Trace Deep-Linking assumed the Temporal `workflowId` is directly usable as the root Langfuse `traceId`. That mapping is unverified and must not be baked into contracts.

Langfuse self-hosting carries a heavy six-component footprint (Web, Worker, PostgreSQL, ClickHouse, Redis, S3/MinIO). Making it a required runtime dependency would bloat the baseline deployment, couple workflow code to a vendor SDK, and let a telemetry outage jeopardize Temporal activities — all contrary to CD-09 and to clean failure isolation. At the same time, teams that do adopt Langfuse need first-class LLM observability (token counts, model names, prompt versions, per-version score analytics) with zero code changes when the integration is switched on.

## Decision

### 1. Optional OTel Exporter Target (Progressive Enhancement)

The core platform runs on Backstage, Temporal, and PostgreSQL with **zero runtime dependency on Langfuse**. Langfuse is supported out of the box strictly as an **optional OTel exporter target**: telemetry is exported asynchronously out-of-band via standard OTLP HTTP/protobuf, with `OTEL_EXPORTER_OTLP_ENDPOINT` pointing at the deployment's collector or, when targeting Langfuse, its native OTLP ingestion endpoint (`/api/public/otel`). This is deployment configuration with no platform code (RFC-001 Option C1); an optional, separately installable OTel span-processor adapter (RFC-001 Option C2) remains a fallback if a spike shows OTLP attribute mapping alone is insufficient. **Langfuse outages never block, fail, or retry Temporal activities**: export uses batching with bounded queues and drop-on-overflow, and dropped-span counts are exported as metrics so silent loss is visible.

### 2. Baseline OTel GenAI Semantic Conventions & Propagation (`3.2.PL-15`, `3.3.PL-05`, `3.7.PL-03`)

All Temporal activities executing LLM calls or tool invocations **shall** emit W3C trace-propagated OpenTelemetry spans adhering to the **OTel GenAI Semantic Conventions** — including `gen_ai.system`, `gen_ai.request.model`, `gen_ai.usage.input_tokens`, and `gen_ai.prompt.version` — enriched with platform attributes `tenantId`, `principalId`, `workflowRunId`, and `langfuse.trace.metadata.skillBundleVersion` (the Git commit SHA / bundle version of the mounted skill pack, per [ADR-004](./ADR-004-gitops-skill-packs-and-supply-chain-governance.md)). Temporal's standard OTel interceptors (`@temporalio/interceptors-opentelemetry`) stitch Backstage ingress spans to worker activity spans (`3.2.PL-15`). Egress/span redaction (`fast-redact` / `jsonpath-plus` policy gates per `3.3.PL-05` and BD-09) applies **before span serialization**, so no secrets or regulated PII/PHI enter trace payloads regardless of the configured exporter.

### 3. Trace Deep-Links with Graceful Fallback (`3.6.PL-16`)

Correlation between a platform run and an observability-backend trace uses the **explicit OTel `traceId`** recorded in run metadata/tags. No contract may assume the Temporal `workflowId` equals a Langfuse `traceId`. UI deep-links are gated behind backend configuration (`observability.langfuse.baseUrl` or a generically configured trace-viewer URL): when no trace viewer is configured, the UI gracefully falls back to copying the OTel `traceId` or linking to the Temporal UI, and never renders a broken vendor link.

### 4. Explicit User Feedback (Thumbs Up/Down) as First-Class Scores

User feedback is recorded as a first-class **`Score`** attached to a `traceId` (with optional `observationId` / `sessionId`) through a **backend feedback adapter** owned by the control plane. The adapter enforces Backstage RBAC and audit logging, uses deterministic score IDs (so re-clicks update rather than duplicate), forwards to the Langfuse REST/SDK surface when Langfuse is enabled, and **gracefully degrades** — persisting local audit/product feedback without failing the request — when Langfuse is unconfigured.

### 5. CF-04 Clarification: What the Tracing-Hook Ban Actually Prohibits

The CD-09 rule prohibits introducing a **parallel proprietary APM/tracing callback API in core** (for example, a platform `TracingPluginHook` or vendor SDK wired into Zones A–C per RFC-001). It explicitly **permits**:

- standard OTel instrumentation via `@opentelemetry/api` and composition-root SDK configuration;
- domain child spans and policy-compliant span attributes emitted from activity code;
- Temporal OTel interceptors (Lane 3 infrastructure interceptors in RFC-001);
- behavioral workflow lifecycle middleware for non-telemetry concerns.

This resolves the tracing-hook portion of CF-04 / `3.1.UR-06`. **BD-11 remains open**: the `.extend()` vs. `.addInterceptor()` consolidation mechanics are decided by RFC-001's dedicated middleware track, not by this ADR.

### 6. Explicit Non-Goals (RELEASE-SCOPE §9)

To preserve zero-dependency portability, the following are permanent non-goals recorded in RELEASE-SCOPE §9:

- **OOS-05:** Runtime Langfuse SDK prompt fetching (`langfuse.getPrompt()`) and Langfuse Prompt Management as a prompt CMS/registry. Prompts and skills remain Git-managed under [ADR-004](./ADR-004-gitops-skill-packs-and-supply-chain-governance.md); per-version trace analytics are achieved by stamping `gen_ai.prompt.version` / `langfuse.trace.metadata.skillBundleVersion` onto spans instead.
- **OOS-06:** Langfuse-hosted LLM-as-a-judge evaluation pipelines. (This excludes only Langfuse-*hosted* evaluation; the general online-evaluation scope question remains with SD-20.)

## Alternatives Considered

1. **Required launch dependency** — Full Langfuse UI, prompt registry, and evals on day one, but every deployment must run ClickHouse, Redis, MinIO, and the Langfuse Web/Worker pair; code couples to Langfuse SDKs; a Langfuse outage can jeopardize workflows if prompts are fetched at runtime. Rejected: unacceptable baseline footprint, vendor lock-in, and operational blast radius for a telemetry system.
2. **Deferred (post-launch)** — Zero extra containers, but risks ad-hoc logging without GenAI span conventions, requiring refactoring later, and loses day-one LLM observability for teams that want it. Rejected: the baseline GenAI span contract is cheap to adopt now and expensive to retrofit.
3. **Langfuse SDK used directly by runtime/core code** — Fastest initial integration, but violates CD-09 and the RFC-001 zone rules, makes Langfuse a de facto required dependency, and breaks exporter portability (Datadog, Tempo, Jaeger, Langfuse become code changes instead of configuration). Rejected.

## Consequences

- `3.7.UR-02` (Langfuse as a launch dependency) is resolved: Langfuse is **optional**, integrated only via OTel. The capability ID is retained for traceability.
- `3.2.PL-15`, `3.3.PL-05`, `3.6.PL-16`, and `3.7.PL-03` requirements must implement the GenAI semantic-convention attribute set, pre-serialization redaction, explicit `traceId` correlation, and config-gated deep-link fallback defined here.
- Feedback surfaces (06) and the feedback adapter must honor the graceful-degradation contract; local feedback persistence is the always-on path, Langfuse forwarding the progressive enhancement.
- Discovery notes that assume direct Langfuse SDK wiring (`@langfuse/vercel-ai`, `langfuse.flushAsync()`), workflowId-as-traceId deep-links, or a Langfuse prompt registry are superseded where they conflict; governing banners in `docs/discovery/` mark this.
- RFC-001 remains `Draft` for BD-08 and BD-11; its Decision C is consumed and answered by this ADR (C1 adopted, C2 as fallback).
- Any future reintroduction of Langfuse-coupled prompt management or hosted evals requires a recorded product-owner decision replacing OOS-05 / OOS-06.

## Sources

- `docs/incoming/LANGFUSE_PROMPT_MGMT.md` — §Comparison of Architectural Options; §Deep Dive: Trade-offs of Your Preferred Path; §Recommended Scope Decision Phrasing; §Explicit User Feedback (Thumbs Up/Down) in Langfuse; §How Langfuse Links Prompt Versions to Traces
- `docs/rfc/RFC-001-portable-core-and-middleware.md` — §2.5 Observability integration and Langfuse packaging; Decision C
- `docs/discovery/02-durable-execution-engine.md` — §Temporal Trace Correlation & Activity-Scoped Telemetry Flush; §Decoupled Worker Interceptors: Context Propagation, Logging & OpenTelemetry
- `docs/discovery/06-backstage-control-plane.md` — §Backstage Trace Deep-Linking for Workflow Runs; §No Custom APM/Tracing Extension Points
- `docs/discovery/07-nfrs-security-observability.md` — §OpenTelemetry Standardization & Ban on Custom Tracing Hooks; §Unified Observability: OpenTelemetry + Langfuse Bridge & Pre-Ingestion Redaction; §Native GenAI OpenTelemetry Span Trees; §LLM Observability & Flight Recorder Architecture
- `docs/requirements/RELEASE-SCOPE.md` — §2 CD-09; §5 SD-12; §6 CF-04; `3.2.PL-15`, `3.3.PL-05`, `3.6.PL-16`, `3.7.PL-03`, `3.7.UR-02`

