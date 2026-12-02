# Langfuse Prompt Management

***\*Making Langfuse an optional OpenTelemetry (OTel) exporter target—a progressive enhancement—is the strongest architectural choice for your launch.\****

Because Langfuse requires a heavy six-component infrastructure footprint (Web, Worker, PostgreSQL, ClickHouse, Redis, and S3/MinIO) and introduces a runtime dependency if used as a prompt CMS, decoupling it via standard OpenTelemetry avoids bloating your baseline deployment while preserving full LLM observability for teams that opt in.

## Comparison of Architectural Options

| Dimension                      | Option 1: Required Launch Dependency                         | Option 2: Optional OTel Exporter Target (Recommended)        | Option 3: Deferred (Post-Launch)                             |
| ------------------------------ | ------------------------------------------------------------ | ------------------------------------------------------------ | ------------------------------------------------------------ |
| **Baseline Infra Footprint**   | **Heavy.** Every deployment must run ClickHouse, Redis, MinIO, Postgres, plus Langfuse Web & Worker. | **Lean.** Core platform runs on Backstage, Temporal, and Postgres; Langfuse is added only via config. | **Lean.** Zero extra containers at launch.                   |
| **Vendor & Stack Lock-in**     | **High.** Code couples directly to Langfuse SDKs (e.g., `langfuse.getPrompt()`), making swaps costly. | **Low.** Workers emit standard OTel GenAI spans; enterprises can route traces to Langfuse, Datadog, or Jaeger. | **Low initially**, but risks ad-hoc logging that requires refactoring later. |
| **Operational Blast Radius**   | **Medium-High.** If Langfuse is down and prompts are fetched at runtime, workflows fail unless fallback caches exist. | **Zero.** Telemetry exports asynchronously out-of-band; Langfuse outages never block Temporal activities. | **Zero.**                                                    |
| **Day-1 Feature Completeness** | Full access to Langfuse UI, prompt versioning, online evals, and cost dashboards out of the box. | Full tracing and cost analytics when configured; prompt management stays in Git/workspace files. | Relies purely on standard logs, metrics, and Temporal Web UI for debugging agent runs. |

## Deep Dive: Trade-offs of Your Preferred Path (Optional OTel Target)

### Pros of Progressive Enhancement

- **Respects Enterprise Platform Reality:** Most organizations adopting a Backstage plugin already have an APM/observability standard (Datadog, Dynatrace, New Relic, Grafana Tempo). Instrumenting your Vercel AI SDK calls with standard OpenTelemetry (`experimental_telemetry: { isEnabled: true }`) lets you export to Langfuse's native OTLP endpoint (`/api/public/otel`) *or* any existing enterprise collector without changing application code.
- **Protects Local Dev & Small Deployments:** Developers and smaller teams do not have to spin up ClickHouse and MinIO just to test an agent workflow locally.
- **Maintains Clean Failure Isolation:** In a Temporal architecture, telemetry should never jeopardize workflow completion. An async OTel exporter with batching drops or queues spans gracefully if the Langfuse endpoint is unreachable.

### Cons & Gotchas to Mitigate Upfront

If you go with Option 2, you must explicitly account for three caveats in your requirements so you don't create technical debt:

1. **You cannot use Langfuse as your primary Prompt Registry at launch.**
   - *The Catch:* While tracing works purely over OTel, Langfuse’s Prompt Management feature requires synchronous API calls via the Langfuse SDK (`langfuse.getPrompt()`). If Langfuse is optional, your core workflows cannot depend on it to resolve prompts.
   - *The Fix:* Keep prompt assembly anchored in your local workspace files, Backstage catalog entities, and Git-backed templates for v1. Treat external prompt registry integration as a separate future extension point.
2. **UI Deep-Links Must Fail Gracefully.**
   - *The Catch:* If your Backstage run-detail UI includes a "View Trace in Langfuse" button, it will break or confuse users when Langfuse isn't configured.
   - *The Fix:* Gate trace links behind a backend capability flag (e.g., `observability.langfuse.baseUrl` configured). When absent, either hide the button or fall back to a generic OTel trace ID copy action / Temporal UI link.
3. **Standardize Span Attributes Early (OTel GenAI Semantic Conventions).**
   - *The Catch:* Plain OTel traces look generic in Langfuse unless they carry specific LLM attributes (token counts, model name, prompt/completion payloads, and your Backstage `tenantId` / `workflowRunId`).
   - *The Fix:* Standardize on OpenTelemetry's **GenAI Semantic Conventions** (`gen_ai.system`, `gen_ai.request.model`, `gen_ai.usage.input_tokens`, plus `langfuse.trace.metadata.*` attributes) in your worker instrumentation layer from day one. That ensures zero code changes when someone flips Langfuse on.

## Recommended Scope Decision Phrasing

- **Decision:** **Optional OTel Exporter Target (Progressive Enhancement).**
- **Baseline Requirement:** All Temporal activities executing LLM calls or tool invocations must emit OpenTelemetry traces adhering to OTel GenAI semantic conventions, enriched with `tenantId`, `principalId`, and `workflowRunId`.
- **Langfuse Integration:** Supported out of the box via OTLP HTTP/protobuf export (`OTEL_EXPORTER_OTLP_ENDPOINT` pointing to `/api/public/otel` with Basic Auth headers) and optional UI deep-linking when configured.
- **Explicit Exclusions at Launch:** Langfuse SDK-coupled features—specifically runtime prompt fetching (`getPrompt`) and Langfuse-hosted LLM-as-a-judge evaluation pipelines—are out of scope for v1 to preserve zero-dependency portability.

## Prompt Management

**Langfuse Prompt Management is a versioned content management system (CMS) and registry for LLM prompts that decouples prompt engineering from your application code and deployments.**

Instead of hardcoding prompt strings inside your TypeScript codebase or redeploying your Temporal workers every time someone tweaks a system instruction, your code fetches the prompt from Langfuse at runtime using a name and an environment label.

### Core Capabilities

- **Immutable Versioning & Environment Labels:** Every edit creates a new immutable version (`v1`, `v2`, `v3`). You assign mutable deployment labels—such as `production`, `staging`, or `latest`—to specific versions. Promoting or rolling back a prompt happens instantly in the Langfuse UI without a Git commit or CI/CD pipeline run.
- **Structured & Templated Prompts:** Supports both plain text prompts and structured chat message arrays (`system`, `user`, `assistant` roles) with `{{variable}}` interpolation. It also lets you store model parameters (like `model: "claude-3-5-sonnet"`, `temperature: 0.2`, or JSON schemas) directly inside the prompt's `config` object alongside the text.
- **Client-Side Caching & Resilience:** The Langfuse SDK (`langfuse.getPrompt()`) caches fetched prompts in memory with a configurable TTL and refreshes them asynchronously in the background. It also supports a hardcoded `fallback` string in your code so that if Langfuse is unreachable on a cold start, your application still runs.
- **Trace & Evaluation Linking:** When your worker passes the fetched prompt object into a trace or Vercel AI SDK telemetry call, Langfuse automatically links every execution back to the exact prompt version used. This lets you compare latency, token cost, and quality scores side by side (e.g., `v2` vs. `v3`).
- **Composability & Playground:** Lets you embed shared prompt snippets across multiple prompts (e.g., a global safety preamble) and test edits interactively in the Langfuse Playground against historical dataset inputs before promoting a version.

### How It Fits (and Clashes) with Your Backstage Platform

In your platform architecture—where system prompts are already assembled dynamically from Backstage workspace files, skills, and entity configurations—adopting Langfuse Prompt Management introduces specific trade-offs:

- **Two Competing Sources of Truth:** If your platform builds prompts from local workspace files and skill definitions in Git, adding Langfuse as a prompt registry splits prompt ownership across two systems unless you explicitly decide which layer owns which part (for example, Langfuse owning base system personas while Backstage workspace files inject repository context).
- **SDK Coupling vs. OTel Portability:** Unlike tracing—which works purely over standard OpenTelemetry without importing Langfuse packages—Prompt Management requires calling the Langfuse SDK (`langfuse.getPrompt()`) inside your Temporal activities, which directly breaks a zero-dependency OTel posture.
- **Determinism in Temporal:** Because prompts can change between workflow retries if fetched dynamically, prompt resolution must happen inside a Temporal **Activity** (or as a workflow input payload) rather than inside deterministic workflow code, ensuring replay safety.

## Where Langfuse Persists Prompts

When you create or update a prompt in Langfuse, it flows through three storage and caching tiers:

- **Primary Source of Truth (PostgreSQL):** Prompt definitions, version history, deployment labels (`production`, `staging`), and JSON configs are persisted as transactional records in **PostgreSQL**. Note: Analytical traces and historical prompt inputs/outputs logged during runs go to ClickHouse and S3, while the prompt registry itself lives in Postgres.
- **Server-Side Cache (Redis / Valkey):** When your Temporal worker calls `GET /api/public/prompts/:name`, the Langfuse Web API checks **Redis** first. If it misses, it queries PostgreSQL and populates Redis so subsequent workers don't hit the database.
- **Client-Side Cache (In-Memory SDK):** Once fetched, the `@langfuse/client` SDK caches the prompt object in your Node.js worker's RAM (default 60s TTL). If a background refresh later fails because Langfuse goes down, the SDK continues serving the stale cached prompt from memory.

## How the Hardcoded Fallback Works

The fallback is purely a runtime argument you pass directly into the SDK call in your TypeScript code. If the SDK has nothing in its in-memory cache (a cold start) and the network call to Langfuse fails, times out, or returns a `404` (e.g., Langfuse is offline or unconfigured), the SDK catches the error and wraps your literal `fallback` string into a compatible `PromptClient` object so `.compile()` still works.

### TypeScript Example (`@langfuse/client`)

```typescript
import { LangfuseClient } from "@langfuse/client";

const langfuse = new LangfuseClient();

/**
 * Fetches the "production" prompt from Langfuse.
 * If Langfuse is unreachable on cold start (or never deployed),
 * the SDK immediately returns the inline fallback string without throwing.
 */
export async function resolveAgentPrompt(repoName: string) {
  const prompt = await langfuse.prompt.get("backstage-code-reviewer", {
    label: "production",
    fallback: "You are a helpful code reviewer for {{repoName}}. Analyze the diff carefully.",
  });

  // Returns true if Langfuse was unreachable and the inline string was used
  if (prompt.isFallback) {
    console.warn("Langfuse unreachable; using bundled fallback prompt.");
  }

  // .compile() works identically whether fetched from Langfuse or using fallback
  return {
    compiledText: prompt.compile({ repoName }),
    isFallback: prompt.isFallback,
  };
}
```

### Key Architectural Implications for Your Platform

- **Zero File Generation:** Langfuse explicitly decided against build-time or disk-based prompt generation to keep the client stateless, as noted in a [Langfuse GitHub discussion](https://github.com/orgs/langfuse/discussions/4165). You are responsible for maintaining the fallback string in your TypeScript code or reading it from your local workspace/skill files.
- **Why This Reinforces Your Launch Scope Decision:** Notice that using `fallback` means maintaining the prompt in *two* places (your Git repo/workspace files *and* Langfuse's PostgreSQL database). Keeping Langfuse strictly as an **optional OTel exporter** at launch avoids this dual-source-of-truth overhead while letting your workspace files remain the single source of truth.

## How Langfuse Links Prompt Versions to Traces

When you pass a fetched prompt object into Vercel AI SDK telemetry, **it serializes the prompt’s metadata (name and exact version number) as a JSON attribute on the OpenTelemetry span (`langfusePrompt`), which Langfuse's ingestion pipeline extracts to establish a relational link.**

- **In Vercel AI SDK:** You pass `fetchedPrompt.toJSON()` into `experimental_telemetry.metadata.langfusePrompt` (or `runtimeContext.langfusePrompt` in AI SDK v7).
- **Under the hood:** The Vercel AI SDK writes that metadata onto the OpenTelemetry span attributes (`ai.telemetry.metadata.langfusePrompt`). When Langfuse receives the OTLP span, its `LangfuseSpanProcessor` / ingestion worker parses that JSON payload (`{ name: "my-prompt", version: 3 }`) and joins the trace generation record to version `3` of `my-prompt` in its database.
- **Fallback caveat:** If Langfuse was unreachable and your code used the inline `fallback` string, `fetchedPrompt.isFallback` is `true` and Langfuse will **not** create a prompt version link on that trace.

## Explicit User Feedback (Thumbs Up/Down) in Langfuse

**User feedback is recorded as a first-class `Score` object attached to a specific `traceId` (and optionally an `observationId` or `sessionId`) via the Langfuse REST API or SDK.**

- **How the flow works in Backstage:**

  1. When your Temporal workflow starts or executes an LLM turn, you already have a deterministic or generated OTel `traceId` (which you return to the Backstage frontend alongside the streamed response).
  2. When a user clicks 👍 or 👎 in your Backstage UI, your frontend sends a request to your Backstage backend (recommended over exposing Langfuse keys in the browser so you can enforce Backstage RBAC and audit logging).
  3. Your Backstage backend calls `langfuse.score.create()` (or hits `POST /api/public/scores`) with `traceId`, `name: "user-feedback"`, `value: 1` (or `0`), `dataType: "BOOLEAN"`, and an optional user comment.

- **Idempotency & Aggregation:** By passing a deterministic score `id` (like `feedback-${traceId}-${userId}`), re-clicking thumbs up/down updates the existing score rather than creating duplicates. Langfuse then aggregates these scores per prompt version, model, or workflow tag.

- **Progressive enhancement alignment:** Because scoring is just an asynchronous API call keyed by `traceId`, you can wrap it in a fire-and-forget call (or store feedback in your own Backstage Postgres table first and forward it to Langfuse only when configured).

## Latency and RAM Footprint of Prompt Caching

**After the first fetch per worker process, prompt retrieval adds effectively zero latency (<1 ms in-memory lookup) and consumes negligible RAM (typically a few kilobytes to a couple of megabytes total).**

- **Latency Profile:**

  - **Cold start (cache miss):** The first time a Temporal worker requests a prompt, it makes a blocking HTTP `GET` to Langfuse (typically **5–30 ms** on an internal VPC/cluster network, or **50–150 ms** over the public internet).
  - **Warm cache (subsequent runs):** The SDK caches the prompt in Node.js memory with a default TTL of **60 seconds** (configurable via `cacheTtlSeconds`). Every subsequent workflow run reads directly from RAM in microseconds.
  - **Background refresh:** Once the 60-second TTL expires, the next call **still returns the cached prompt immediately** with zero added latency and triggers an asynchronous background refresh to update the cache for future calls.

- **RAM Consumption:**

  - Each cached prompt is just a small JavaScript object containing the template string/chat array, metadata, and JSON config (usually **2 KB to 20 KB** per prompt).
  - Even if a worker caches **500 distinct prompts**, the total heap footprint is roughly **1–10 MB**—a rounding error compared to the V8 isolates `@temporalio/worker` spins up for workflow sandboxes. Note: On the Langfuse server side, Redis uses a 300s TTL for prompt caching, and Langfuse recommends ~1 GB of Redis RAM per 100,000 ingested events/minute—which is driven by trace queue volume, not prompts.

## What Are ClickHouse and MinIO?

Both are specialized infrastructure stores required by self-hosted Langfuse to handle high-throughput observability data at low cost:

- **ClickHouse:** An open-source, high-performance **column-oriented OLAP (analytical) database**. Traditional row-based databases like PostgreSQL slow down when aggregating millions of nested LLM traces, token counts, and latency percentiles. ClickHouse stores data by column rather than row, allowing Langfuse to ingest tens of thousands of trace spans per second and run sub-second analytics queries across millions of historical agent runs.
- **MinIO:** An open-source, self-hosted **S3-compatible object storage server**. Because LLM prompts, RAG context windows, and tool outputs can be huge (hundreds of kilobytes or multi-megabyte multimodal payloads), storing raw payloads directly inside ClickHouse or Postgres bloats database disks and degrades query speed. Langfuse writes raw ingestion events, large prompt/completion blobs, and dataset exports to MinIO (or AWS S3 / GCS in cloud deployments) and stores pointers to them in ClickHouse.

## Analysis: "Two Competing Sources of Truth" vs. Your Skills Supply Chain Scope

Your open scope decision on **Skills supply chain** (*GitOps skill bundles, agent-authored skill PRs, third-party capability-pack distribution*) directly collides with Langfuse Prompt Management. **If your platform adopts GitOps and PR-based workflows for skills, using Langfuse Prompt Management creates a split-brain governance problem that undermines your supply chain model.**

### Where the Conflict Happens

1. **GitOps & PR Review vs. Mutable UI Labels:**
   - Your skills supply chain relies on **Git as the system of record**: skills are versioned in repositories, validated via CI pipelines, reviewed via pull requests (including agent-authored skill PRs), and promoted through GitOps.
   - Langfuse Prompt Management assumes **Langfuse Postgres is the system of record**: users edit prompts in a web UI and flip mutable labels (`production`) directly in the database without a commit, PR review, or CI gate. If an engineer or PM edits a prompt in Langfuse, it bypasses your Git audit trail and breaks reproducibility across environments.
2. **Bundled Artifacts vs. Remote Fetch:**
   - Skills (`SKILL.md`, tool schemas, guardrails, and sub-prompts) are cohesive capability packs distributed as versioned bundles. Splitting a skill so that its tool definitions live in a GitOps bundle while its system prompt lives in Langfuse creates version skew—where a `v2` tool schema in Git runs against a `v1` prompt in Langfuse.
3. **Agent-Authored Skill PRs:**
   - If you plan to support agents proposing improvements to their own skills via automated PRs, those agents need a single, deterministic text representation in Git to diff and patch. Having prompts locked inside Langfuse's PostgreSQL database breaks that loop unless you build a bidirectional sync daemon (which is fragile and notorious for merge conflicts).

### How to Resolve Both Decisions Cleanly

- **Keep Git/Bundles as the Single Source of Truth:** Treat prompts and skills uniformly as **declarative artifacts governed by your Skills Supply Chain** (GitOps bundles + artifact registry).
- **Pass Version Metadata via OTel Attributes (Zero SDK Coupling):** You don't need Langfuse Prompt Management to get per-version trace analytics in Langfuse. Simply stamp your GitOps bundle version or skill commit SHA onto your OTel spans (`langfuse.trace.metadata.skillBundleVersion` or `gen_ai.prompt.version`). You get full version-over-version cost, latency, and thumbs-up/down score comparisons in Langfuse while keeping 100% GitOps governance.