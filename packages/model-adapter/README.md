# `@ai-crew-suite/model-adapter`

> **Architectural Zone:** Zone C (Adapters) — `ADR-019`
> **Workstream Owner:** W03 (`docs/implementation/03-reasoning-runtime.md`)

`@ai-crew-suite/model-adapter` is the sole runtime LLM integration boundary for **AI Crew Suite**. It bridges the portable reasoning policies in `@ai-crew-suite/reasoning-core` (Zone B) to the Vercel AI SDK (`ai`, `@ai-sdk/provider`) and configured vendor provider SDKs while enforcing tenant data-sensitivity routing, endpoint failover, FinOps token metering, and OpenTelemetry GenAI observability.

## Responsibilities

- **Sole Runtime AI SDK & Provider Execution Site (`src/executor.ts` — `CD-06` / `ADR-019`):**
  - Implements the Zone A/B `ModelExecutor` port using `generateText`, `streamText`, and `embed` from `ai` and registered `@ai-sdk/<vendor>` provider adapters.
  - Translates vendor responses, tool calls, and streaming chunks into canonical platform-owned `AgentStreamPart` events (`ADR-010`) while suppressing raw private-reasoning traces from unauthorized egress.
  - Preserves canonical tool/parameter schemas (`@ai-crew-suite/workflow-core`) as authoritative so provider-specific schema re-sanitization never alters platform tool contracts (`OC6`).
- **Logical Model Routing, Auth Profile Rotation & Failover (`ADR-014` / `ADR-021`):**
  - Resolves logical model aliases (`reasoning`, `fast`, `embedding`, etc.) against verified `TenantRef` eligibility, data-sensitivity policies (`3.1.PL-06`), and optional admin-registered per-tenant provider credentials (`3.6.UR-07`).
  - Rotates provider auth profiles and executes ordered secondary-model failover on transient `429`/`5xx`/quota errors, coordinating with `@ai-crew-suite/reasoning-core` per-worker endpoint cooldowns (`[5s, 60s]`) without applying cooldowns to principal auth or policy denials.
- **FinOps Token & Cost Metering (`ADR-009` / `RFC-005`):**
  - Captures exact input/output/cached token counts from every model call and records settlement entries to `FinOpsLedgerStore`—explicitly flagging `UNKNOWN` usage/cost entries rather than treating missing vendor usage telemetry as zero (`WB40`).
- **OpenTelemetry GenAI Instrumentation & Pre-Ingestion Redaction (`ADR-003` / `ADR-008`):**
  - Emits standard OTel GenAI semantic attributes (`gen_ai.*`) on model spans with raw prompt/completion capture disabled by default unless permitted by `RedactionEngine` policy (`ADR-003`).

## Boundary Rules

Per `CD-06`, `ADR-003`, `ADR-019`, and `3.7.PL-17`:

- **Exclusive Runtime AI SDK Boundary:** This package is the **only** workspace permitted to import runtime functions from `ai` or vendor `@ai-sdk/<vendor>` packages (Zone B `reasoning-core` is restricted strictly to provider-neutral `import type` from `ai` and `@ai-sdk/provider`, and Zone A `workflow-core` forbids all AI SDK imports).
- **No Langfuse Runtime SDK (`ADR-003`):** Observability flows exclusively through `@opentelemetry/api` spans exported by the Zone D composition root; Langfuse prompt management (`OOS-05`) and hosted evals (`OOS-06`) are excluded.
- **Prohibited Dependencies:** Must **not** import `@backstage/*` server DI (`coreServices`), `@temporalio/*` workflow/worker packages, storage drivers (`pg`, `ioredis`), or upward Zone D composition roots (`apps/*`).

## Related Specifications

- **Master Plan:** `docs/implementation/00-IMPLEMENTATION-PLAN.md` (§1, Layer 0 `L0.4`, Workstream `W03`)
- **Workstream Plan:** `docs/implementation/03-reasoning-runtime.md`
- **Requirements:** `docs/requirements/03-agent-reasoning-runtime.md` (`REQ-300`-`REQ-333`) and `07-nfrs-security-observability.md` (`REQ-022`-`REQ-025`, `REQ-032`, `REQ-041`, `REQ-049`)
- **ADRs & RFCs:** `ADR-003`, `ADR-008`, `ADR-009`, `ADR-010`, `ADR-013`, `ADR-014`, `ADR-019`, `ADR-021`; `RFC-001`, `RFC-002`, `RFC-004`, `RFC-005`, `RFC-006`, `RFC-008`
