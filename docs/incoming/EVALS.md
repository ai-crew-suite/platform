# Evals

### Unresolved Scope Decisions

| ID | Decision | Affects | Blocking? |
| :-- | :-- | :-- | :-- |
| SD-20 | **Evaluations.** Offline CI evals only, or also online production evals, continuous eval loop, and trust KPIs. | 03, 07 | No |

We had this item in "Reconciliation-specific work":

| #    | Actionable item | Owner | Source |
| :--- | :-------------- | :---- | :----- |
| 11 | **Comparative evaluation gate.** A preregistered comparison against the direct-agent path before scaling, measuring accepted landed outcomes, false-success rate, total cost including unknown usage, elapsed and supervision time, and recovery. | 07 | 07 §Projection-to-Telemetry Correlation & Pre-Scale Comparative Benchmarking (P5); related SD-20 |

And this from "General capabilities from P0–P17":

| Item | Lesson | Where it is scoped |
| :-- | :-- | :-- |
| P12 | Immutable revision identity; offline regression replay; online evals; staged rollout and rollback. | Proposed Launch: 01, 07. Unresolved: SD-20, SD-21. |

## Unclear Ownership

| ID | Concern | Appears In | Proposed Owner | Rationale |
| :-- | :-- | :-- | :-- | :-- |
| OWN-09 | Evaluations | 03, 07 | 07 | Test and eval standards are cross-cutting. |

## Out of Scope

| ID | Excluded Capability | Source / Related IDs | Rationale |
| :-- | :-- | :-- | :-- |
| OOS-06 | **Langfuse-hosted LLM-as-a-judge evaluation pipelines:** Langfuse-managed eval runners, Langfuse dataset/LLM-judge pipelines hosted in the Langfuse deployment, and any platform runtime dependency on Langfuse evaluation APIs. | `docs/incoming/LANGFUSE_PROMPT_MGMT.md` (§Recommended Scope Decision Phrasing — Explicit Exclusions at Launch); 07 §Two-Tier CI/CD Regression & Evaluation Pipeline; SD-12 (resolved); [ADR-003](../adr/ADR-003-otel-genai-observability-and-optional-langfuse.md) | Permanently excluded to keep the observability integration OTel-only and exporter-portable. This excludes only Langfuse-*hosted* evaluation: offline CI evaluation (`3.7.PL-16`) and the general online-evaluation scope question (SD-20) are unaffected, and harvested traces/feedback may still feed offline evaluation datasets. |

### What OOS-06 actually excludes vs. leaves open

| Capability | Status under OOS-06 | Why |
| --- | --- | --- |
| **Langfuse-hosted LLM-as-a-Judge workers** (configured/executed inside Langfuse) | **Excluded** | Couples your platform to Langfuse's proprietary eval runner, worker infrastructure, and management APIs. |
| **Platform runtime calls to Langfuse Evaluation/Dataset APIs** | **Excluded** | Keeps your runtime strictly OTel-only (`ADR-003`) so traces can be pointed at any OTLP collector without code changes. |
| **Offline CI evaluation (`3.7.PL-16`)** | **In Scope (Unaffected)** | Runs in *your* CI pipeline using *your* test runner and LLM credentials. Portable regardless of observability backend. |
| **General online evaluation (`SD-20`)** | **Open Decision (Unaffected)** | Means *if* you do online production evals later, your platform can run them itself (e.g., via your own async worker/interceptor emitting standard OTel spans/events) rather than outsourcing execution to Langfuse. |
| **Harvesting traces/feedback for offline datasets** | **Allowed** | Exporting OTel traces (and later pulling or exporting failures into local test fixtures) does not make your runtime depend on Langfuse's evaluation engine. |

## Capability Map Items

### 3.7.PL-16 Offline CI evaluation with trajectory replay and golden datasets.

This proposes testing agent behavior before release, using curated examples rather than production traffic:

- **Trajectory replay:** Check a recorded or scripted sequence of model and tool interactions-for example, that a write operation requires approval.
- **Golden datasets:** Run representative inputs and edge cases with expected outcomes and grading rules to catch regressions in prompts, models, or tools.

"Offline" means evaluation outside the live user workflow; discovery also describes golden evaluations using live model endpoints, so it doesn't necessarily mean network-free. Fully mocked replay can be deterministic, but it cannot by itself measure how a changed live model behaves.

Online production evaluation remains unresolved under SD-20. See [evaluation proposal](docs/discovery/07-nfrs-security-observability.md#L84).

### 3.7.UR-03 Online production evals and developer-trust KPIs (SD-20).

SD-20 asks whether launch includes more than the proposed offline CI evaluations:

- **Online production evals:** Sample real runs and score them asynchronously for issues such as task completion or unsupported answers.
- **Developer-trust KPIs:** Track signals such as approval / rejection rates, feedback, and whether agent-created PRs are merged.

These signals can reveal problems that test fixtures miss, but require decisions about privacy, sampling, review, and how metrics are interpreted. A rejection or unmerged PR alone does not prove poor quality.

See [online evaluation](docs/discovery/07-nfrs-security-observability.md#L84) and [trust KPIs](docs/discovery/07-nfrs-security-observability.md#L498).

## What are Offline & Online Evals

**Offline evals are pre-deployment regression tests run against static datasets in CI, while online evals are asynchronous quality checks run against live production traffic.**

For agentic workflows, both are critical because traditional unit tests cannot catch non-deterministic failures like tool-selection loops, context drift, or prompt regressions. Langfuse supports **both**, and—crucially for your `OOS-06` and `ADR-003` constraints—you can structure both `3.7.PL-16` and `3.7.UR-03` so your platform owns the evaluation execution while optionally reporting results to Langfuse when it is present.

### Offline vs. Online Evals: Problem, Mechanics, and Value

| Dimension                          | Offline Evaluations (`3.7.PL-16`)                            | Online Evaluations (`3.7.UR-03` / `SD-20`)                   |
| ---------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------ |
| **What problem does it solve?**    | **Regression prevention before shipping.** Stops a prompt tweak, model swap, or tool-schema change from silently breaking known workflows. | **Observing the "unknown unknowns" in production.** Catches real-world edge cases, distribution shift, and silent hallucinations that never existed in your static test set. |
| **How does it work?**              | A test runner feeds curated inputs (golden datasets) through your agent, then grades the output using deterministic assertions (JSON schema, regex, tool-call sequence) and/or an LLM-as-a-Judge. | Live requests execute normally. In parallel or asynchronously (often sampled at 5–20%), an evaluator inspects the recorded trace/output and emits quality scores alongside explicit user feedback (thumbs up/down). |
| **Why is it valuable for agents?** | Agents compound errors across multi-step reasoning and tool calls. Offline evals verify trajectory efficiency (did it take 3 steps or 15?) and tool-argument accuracy before merge. | User inputs in production are messy and multi-turn. Online evals surface failing trajectories and feed real production failures back into your offline CI dataset (the continuous eval loop). |

## Langfuse Evals

In Langfuse, every evaluation produces a unified `Score` object—whether it comes from a pre-deployment CI test, a live production judge, or a user clicking thumbs-down.

Because your project treats Langfuse as an optional dependency, the key architectural boundary to understand is how **traces** (which can be pure OpenTelemetry) interact with **scores and datasets** (which require either Langfuse's REST API/SDK or UI-configured evaluators).

### How Langfuse structures evaluations

- **Scores as the universal currency.** Every check—numeric (`0.0–1.0`), boolean, categorical, or free-text—is stored as a `Score` attached to a trace, an individual span (observation), a multi-turn session, or an experiment run.
- **Three evaluator types.** You can generate scores via deterministic **Code evaluators** (Python/JS assertions run in Langfuse or pushed from your own CI), **LLM-as-a-Judge / Decision models** (configured in Langfuse to grade outputs against a rubric), or **Human annotations** (user feedback buttons or internal annotation queues).

### Breaking down your planning note

Your note outlines a maturity spectrum for how deeply Langfuse is wired into your release and runtime lifecycle:

| Scope Level                    | What it means in Langfuse                                    | Architectural impact when Langfuse is optional               |
| ------------------------------ | ------------------------------------------------------------ | ------------------------------------------------------------ |
| **1. Offline CI evals only**   | You maintain curated **Datasets** (input + expected output pairs) and run **Experiments** in CI before merging or deploying to catch regressions. | **Low coupling.** Your core runtime stays 100% pure OTel. Only your CI test runner needs the Langfuse SDK/API (or OTel experiment attributes) to push run results and block deploys if scores drop. |
| **2. Online production evals** | Langfuse runs evaluators asynchronously against sampled live traces at ingestion time (e.g., 10% of traffic) without re-executing your agent, alongside explicit end-user feedback. | **Zero runtime code changes for judges; thin API call for feedback.** Server-side LLM judges and code evaluators work directly off the OTel spans you already export. End-user thumbs-up/down requires calling Langfuse's `scores` REST endpoint (OTLP span attributes do not auto-map to scores). |
| **3. Continuous eval loop**    | Production failures and low-scoring traces are triaged in **Annotation Queues** and promoted into **Datasets** so new edge cases automatically become offline CI regression tests. | **Operational workflow, not runtime coupling.** Happens inside the Langfuse UI/SDK by curating production traces into test sets. If Langfuse is disabled for an adopter, your CI falls back to static local fixtures. |
| **4. Trust KPIs**              | Aggregating scores over time in **Score Analytics** and custom dashboards (e.g., task completion rate, faithfulness, human-vs-judge calibration agreement, latency/cost per successful run) to measure platform reliability. | **Reporting layer.** Requires Langfuse to be enabled in that environment to compute longitudinal metrics; without it, teams only have raw infrastructure telemetry (latency, token counts, error rates). |

### Practical recommendation for an optional-dependency architecture

If you are scoping this for an agentic workflow platform where Langfuse is optional, **start with Offline CI Evals + Passive Online Evaluators, and expose a thin `FeedbackSink` interface for user ratings**:

1. **Keep runtime tracing pure OTel.** Standardize on `gen_ai.*` attributes and ensure your root workflow span captures the final input and output. Langfuse v4 evaluates at the observation level, so putting clean inputs/outputs on the root span lets adopters turn on server-side LLM-as-a-Judge in Langfuse without changing a line of agent code.
2. **Decouple user feedback from OTel.** Because Langfuse's OTLP endpoint (`/api/public/otel`) does not convert span attributes into `Score` objects, expose a lightweight, no-op-by-default score/feedback adapter in your platform that calls Langfuse's [Scores API](https://langfuse.com/docs/evaluation/evaluation-methods/scores-via-sdk) only when Langfuse is configured.
3. **Separate offline test execution from score storage.** Run your deterministic assertions and local evals (e.g., Vitest/Promptfoo) in CI as your baseline gate, and treat uploading experiment runs to Langfuse Datasets as an optional reporter step for teams that want side-by-side historical diffs and Trust KPI dashboards.

## Why Langfuse-hosted evals break OTel portability

If you were to put Langfuse-hosted LLM-as-a-Judge pipelines in scope for your platform, you would run into four architectural traps:

- **Non-OTel API coupling:** Standard OpenTelemetry (`OTLP`) only exports spans, metrics, and logs. It has no standard protocol for managing datasets, triggering remote LLM judge runners, configuring evaluator rubrics, or querying evaluation results. Supporting Langfuse-hosted evals forces your platform runtime or control plane to depend directly on Langfuse's proprietary REST/SDK APIs (`datasets`, `dataset-runs`, `evals`, `scores`).
- **Hosting & operational blast radius:** Langfuse's hosted LLM-as-a-Judge evaluators do not run inside your OTel collector—they run asynchronously on **Langfuse's own worker infrastructure** (using LLM API keys configured inside Langfuse). If an enterprise adopter self-hosts your platform in an air-gapped environment, uses Datadog/Arize/Grafana instead of Langfuse, or deploys a minimal Langfuse setup without configuring judge workers and external model credentials, any platform feature relying on Langfuse-hosted evals breaks.
- **Duplicated evaluation logic (Two-Tier CI/CD conflict):** Look at your referenced doc (`07 §Two-Tier CI/CD Regression & Evaluation Pipeline` and `3.7.PL-16`). Because your platform already owns an **offline CI evaluation pipeline**, letting Langfuse host a second evaluation pipeline splits your grading logic, rubrics, and LLM judge credentials across two systems—one in your repo/CI and one inside Langfuse's database.
- **Control-plane bleed:** Once your platform manages Langfuse datasets or judge configurations via API, your platform stops being an *instrumented runtime* and becomes a *Langfuse management wrapper*.

## Langfuse Feature Map

Langfuse breaks down into 6 core feature areas that cover the full lifecycle of building, monitoring, and improving LLM and agentic applications.

For an architecture treating Langfuse as an optional dependency, these areas cleanly separate into **passive telemetry ingestion** (which can be pure OpenTelemetry) and **active platform workflows** (which require Langfuse's SDK, REST API, or UI).

### 1. Tracing & Observability

Captures the end-to-end execution tree of an agent or LLM chain—including nested tool calls, retrieval steps, retries, latency, and token/cost usage.

- **Key primitives:** **Traces** (a single end-to-end request), **Observations/Spans** (individual LLM generations, tool executions, or sub-workflows), and **Sessions** (multi-turn conversations grouped by `session_id`).
- **Integration:** Accepts native **OpenTelemetry (OTLP)** traces directly, making it the easiest layer to keep vendor-neutral.

### 2. Prompt Management

Acts as a lightweight, version-controlled CMS for system and user prompts so teams can iterate on prompt templates without redeploying application code.

- **Key primitives:** Versioned text/chat templates, **deployment labels** (e.g., `production`, `staging`), client-side caching, and **trace linking** (every trace records the exact prompt version that produced it).

### 3. Evaluations & Scoring

Provides a unified scoring model (`Score` objects attached to traces, spans, or sessions) to measure output quality across development and production.

- **Key primitives:** **LLM-as-a-Judge** evaluators (configured in the UI to grade live or historical traces), **Custom/Code evaluators** pushed via SDK/API, and **End-User Feedback** (thumbs up/down or 1–5 ratings).

### 4. Datasets & Experiments

Enables structured, repeatable offline testing against curated collections of edge cases and golden examples before shipping changes.

- **Key primitives:** **Datasets** (collections of input + expected output items), **Dataset Runs / Experiments** (executing a new prompt, model, or agent graph against a dataset), and side-by-side diffing of score regressions, latency, and cost.

### 5. Human Annotation Queues

Supports human-in-the-loop (HITL) review workflows where subject-matter experts grade production outputs and curate training/test data.

- **Key primitives:** **Annotation Queues** (filtered streams of traces routed to human reviewers), structured scoring rubrics, and one-click promotion of reviewed production traces into **Datasets**.

### 6. Metrics, Dashboards & Analytics

Aggregates operational and quality telemetry over time to track system health, unit economics, and trust KPIs.

- **Key primitives:** **Model & Token Cost Tracking** (automatic pricing calculation across providers), **Score Analytics** (tracking quality trends and human-vs-LLM-judge calibration), and **Custom Dashboards** (filtering latency, error rates, and quality by user, environment, or prompt version).

