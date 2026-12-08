# `@ai-crew-suite/reasoning-core`

> **Architectural Zone:** Zone B (Reasoning Core) — `ADR-019`
> **Workstream Owner:** W03 (`docs/implementation/03-reasoning-runtime.md`)

`@ai-crew-suite/reasoning-core` implements the portable, deterministic agent reasoning engine, prompt assembly pipeline, bounded tool-call loop, and provider-neutral stream transformations for **AI Crew Suite**.

Designed for millisecond headless unit testing with zero network, database, or vendor runtime dependencies, it operates strictly over the portable contracts in `@ai-crew-suite/workflow-core` (Zone A) and provider-neutral type definitions from the Vercel AI SDK.

## Responsibilities

- **Pure 3-Layer System Prompt Renderer (`src/prompt/` — `OC4` / `OC5` / `OC6`):**
  - Implements the side-effect-free `buildAgentSystemPrompt` pipeline separating an immutable, cache-friendly prefix above the prompt-cache boundary from a typed volatile suffix below it.
  - Supports `full`, `minimal`, and `none` prompt modes, enforces bootstrap section ceilings (`20,000` chars per file / `60,000` chars total), escapes untrusted inbound delimiters with per-turn randomized `<external_data_...>` boundaries, attaches uniform `projectionVersion` headers, and locks immutable system invariants against self-editing drift (`CDF`).
  - Instructs the model on `PermissionsService` / `CapabilityGateway` denials not to attempt shell/exec or alternate-tool workarounds and to surface only `PolicyEvaluator`-verified recovery pathways (`OC6`).
- **Bounded Model / Tool-Call Loop & Retry-Chain Pruning (`src/loop/` — `CDF2` / `ADR-009`):**
  - Orchestrates iterative reasoning turns, parallel read-only tool batches (`maxConcurrentReads = 8`), structured clarifications, and auxiliary inference within multiplicative logical-run budgets (`maxSteps`, `maxTotalTokens`, `maxSpend`, `maxWallClockMs`).
  - Enforces a `3`-attempt tool argument/validation repair circuit breaker (`1` initial + up to `2` retries) and prunes resolved intermediate failed tool-call/error turns from the **active model prompt projection** upon recovery to prevent few-shot error imitation while preserving every individual failed attempt in canonical `SessionStore`, `RunStore`, and `AuditLogSink` records.
  - Emits Zod-validated pre-compaction memory flush candidates routed through `RedactionEngine` and `provisional` staging (`OC2`).
- **Logical Model Selection & Endpoint Cooldown State Machine (`src/routing/` — `ADR-014`):**
  - Evaluates logical model eligibility against `TenantRef` and data-sensitivity policies (`3.1.PL-06`) and manages per-worker endpoint cooldown state (`[5s, 60s]`, default `15s`) and ordered failover candidates—never placing endpoints on cooldown for principal auth or policy denials.
- **Provider-Neutral Stream Mapping & Offline Evaluation (`src/stream/` — `ADR-010` / `ADR-013`):**
  - Transforms model stream events into canonical `AgentStreamPart` projections (`ADR-010`), suppresses private reasoning tokens from unauthorized egress, and supports deterministic offline evaluation trajectories (`ADR-013`).

## Boundary Rules

Per `CD-06`, `ADR-018`, `ADR-019`, and `3.7.PL-17`:

- **Type-Only AI SDK Allowance (`ADR-019` Q1 / Q11):** May use `import type` from provider-neutral `ai` and `@ai-sdk/provider` ONLY (enforced with `verbatimModuleSyntax` and `@typescript-eslint/consistent-type-imports`).
- **Zero Runtime SDKs or I/O:** Must **not** import runtime functions from `ai`, vendor `@ai-sdk/<vendor>` packages, `@backstage/*`, `@temporalio/*`, storage drivers, or ambient I/O globals (`fetch`, `fs`, `net`, `child_process`, `process.env`).
- **Platform-Owned Persisted Schemas (`ADR-018`):** All persisted state, checkpoints/milestones, and wire schemas use platform-owned versioned types from `@ai-crew-suite/workflow-core`, never raw AI SDK message types.

## Related Specifications

- **Master Plan:** `docs/implementation/00-IMPLEMENTATION-PLAN.md` (§1, Layer 0 `L0.4`, Workstream `W03`)
- **Workstream Plan:** `docs/implementation/03-reasoning-runtime.md`
- **Requirements:** `docs/requirements/03-agent-reasoning-runtime.md` (`REQ-300`-`REQ-333`) and `07-nfrs-security-observability.md` (`REQ-022`-`REQ-025`, `REQ-032`, `REQ-041`, `REQ-049`)
- **ADRs & RFCs:** `ADR-003`, `ADR-008`, `ADR-009`, `ADR-010`, `ADR-013`, `ADR-014`, `ADR-018`, `ADR-019`; `RFC-001`, `RFC-002`, `RFC-004`, `RFC-005`, `RFC-006`, `RFC-008`
