# `@ai-crew-suite/workflow-core`

> **Architectural Zone:** Zone A (Portable Contracts & Authoring SDK) — `ADR-019`
> **Workstream Owner:** Layer 0 (`L0.1`-`L0.5`) & W01 (`docs/implementation/01-authoring-sdk.md`)

`@ai-crew-suite/workflow-core` is the zero-framework, portable foundation of **AI Crew Suite**. It defines the fluent workflow authoring SDK, serializable `graphIR` and `DefinitionManifest` schemas, canonical error taxonomy, tenant/principal identity contracts, capability governance ports, canonical event schemas, and business persistence ports.

Every domain workflow definition and every downstream subsystem (`reasoning-core`, `temporal-adapter`, `storage-postgres`, `capability-adapter`, `plugin-platform-backend`) builds on these contracts without coupling to Backstage, Temporal, storage drivers, or LLM provider SDKs.

## Responsibilities

- **Versioned `graphIR`, `DefinitionManifest` & Canonical Hashing (`src/ir/` — `ADR-018` / `ADR-020`):**
  - Defines `SerializedGraphIR` (`irVersion: 1`), `DefinitionManifest` (`manifestVersion: 1`), and `(definitionId, manifestDigest, handlersDigest)` revision identity.
  - Performs iterative pre-parse prototype-key rejection (`__proto__`, `prototype`, `constructor`), pure structural topology validation (rejecting duplicate nodes, dangling edges, unguarded cycles, unreachable nodes, and exclusive choices with `errorPolicy: 'continue'` lacking an explicit error route), and deterministic SHA-256 digesting.
- **Fluent Workflow Authoring SDK & `.extend()` (`src/builder/` — `ADR-017` / `ADR-019`):**
  - Provides `createWorkflow`, `.addStep`, `.addChoice` (closed exclusive routing with `no_branch_matched`), `.addParallelForEach` (typed fan-out/join), `.checkpoint` (business milestone declarations), `.configureVersion` (mid-flight migration declarations), `.extend({ authoring?, execution?, events? })` (sole author extension API; `.addInterceptor()` retired), and sealing `.compile()`.
  - Separates data-only `DefinitionManifest` outputs (consumed by the Backstage control plane) from worker-side handler registries (`CD-05` / `ADR-020`).
- **Canonical Error Taxonomy (`src/errors/` — `ADR-014` / `RFC-002`):**
  - Defines `PlatformError` and versioned, shape-validated `NodeErrorEnvelope` DTOs (`code`, `disposition`, `httpStatus`, `messageKey`, `retryAfterMs?`, sanitized `params`), preserving retryability semantics and uncertain-outcome classification (`dispatch_outcome_unknown` / timed-out writes).
- **Identity, Governance, Event & Business Port Contracts (`src/identity/`, `src/governance/`, `src/events/`, `src/ports/`):**
  - **Identity (`ADR-001` / `ADR-021`):** Branded `TenantRef`, `PrincipalRef`, `StandingMode`, `ConnectionBinding`, and immutable `RunIdentity`.
  - **Governance (`ADR-007` / `ADR-015` / `RFC-400`):** `CapabilityDescriptor`, `CapabilityGateway` (`stage` / `invoke` / `commit`), `TokenBroker` (`CredentialIntent` / `SecretEnvelope`), `CredentialStore`, `KeyProtectionProvider`, and 5-stage `ApprovalRequest` / `ApprovalDecision` envelopes.
  - **Events & Stores (`ADR-006` / `ADR-009` / `ADR-010` / `ADR-020`):** `run_events` / `AgentStreamPart` wire schemas, `RunStore`, `SessionStore`, `ArtifactSink`, `AuditLogSink`, `FinOpsLedgerStore`, `RevisionCatalogStore`, and deterministic `Clock` / `IdGenerator` ports (`ADR-019` Q12).

## Boundary Rules

Per `ADR-018`, `ADR-019`, and `3.7.PL-17`:

- **Zero-Framework Portable Zone A:** Must **never** import (even via `import type`) `@backstage/*`, `@temporalio/*`, `ai`, `@ai-sdk/*`, `express`, React, or storage/cache drivers (`pg`, `ioredis`, etc.), nor reference ambient I/O globals (`fetch`, `fs`, `net`, `child_process`, `process.env`).
- **Sole Telemetry Port (`ADR-019` Q3):** `@opentelemetry/api` is the only telemetry dependency permitted in Zone A; no custom `TelemetrySink` interface exists.
- **Public Schema Boundary (`ADR-018` Q2):** Public `.d.ts` exports expose Standard Schema / JSON Schema contracts rather than raw Zod types so downstream workflow authors are insulated from Zod major-version churn.

## Related Specifications

- **Master Plan:** `docs/implementation/00-IMPLEMENTATION-PLAN.md` (§1, Layer 0 `L0.1`-`L0.5`, Workstream `W01`)
- **Workstream Plan:** `docs/implementation/01-authoring-sdk.md`
- **Requirements:** `docs/requirements/01-workflow-authoring-sdk.md` (`REQ-100`-`REQ-137`) and `07-nfrs-security-observability.md` (`REQ-001`, `REQ-010`, `REQ-028`, `REQ-051`)
- **ADRs & RFCs:** `ADR-001`, `ADR-004`, `ADR-006`, `ADR-007`, `ADR-009`, `ADR-010`, `ADR-014`, `ADR-015`, `ADR-017`, `ADR-018`, `ADR-019`, `ADR-020`, `ADR-021`; `RFC-001`-`RFC-501`
