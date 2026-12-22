# `@ai-crew-suite/plugin-platform`

> **Architectural Zone:** Zone C (Frontend Adapter) — `ADR-019`
> **Workstream Owner:** W06 (`docs/implementation/06-backstage-control-plane.md`)

`@ai-crew-suite/plugin-platform` is the Backstage React frontend plugin for **AI Crew Suite**. It renders the Run Inspector, workflow launch forms, human-in-the-loop approval and re-consent cards, FinOps usage views, and operator fleet-health surfaces over the canonical REST and Server-Sent Events (SSE) APIs exposed by `@ai-crew-suite/plugin-platform-backend`.

## Frontend Extensions

The plugin registers three Backstage New Frontend System extensions:

- `page:ai-crew-suite/run-inspector` at `/ai-crew-suite/runs` renders the control-plane
  workflow launcher and Run Inspector.
- `entity-content:ai-crew-suite/workflows` renders `EntityAiWorkflowsContent` on
  Catalog entity pages at `/ai-workflows`, with the title **AI Workflows**.
  The tab reads the active entity with `useEntity()` and pre-populates its
  Catalog entity, TechDocs, and Kubernetes context.
- `page:ai-crew-suite/connected-accounts` at
  `/ai-crew-suite/connections` renders principal-owned provider connections,
  connect/reconnect actions, and honest `Disconnected` versus
  `Revocation Pending` results.

Legacy `createApp` applications can mount the exported component directly:

```tsx
import { EntityLayout } from '@backstage/plugin-catalog';
import { EntityAiWorkflowsContent } from '@ai-crew-suite/plugin-platform';

<EntityLayout.Route path="/ai-workflows" title="AI Workflows">
  <EntityAiWorkflowsContent />
</EntityLayout.Route>
```

## Attaching Prompt Context

Both the workflow launch form and clarification responses accept interactive
Backstage mentions:

- `@catalog:<entity-ref>`
- `@techdocs:<entity-ref>`
- `@kubernetes:<entity-ref>`

Mentions can be typed in a prompt or entered through **Add context**. Resolved
sources appear as removable chips with a required/optional toggle. Resolution
uses the authenticated prompt-context backend; unavailable and unauthorized
sources share the same non-enumerating notice. Selected sources are submitted as
the run or clarification request's `contextSources`.

Entity-page launches start with all three source kinds for the active entity:
Catalog is required, while TechDocs and Kubernetes are optional.

## Responsibilities

- **Typed HTTP & SSE Stream Client (`src/api/` — `ADR-010` / `RFC-006` / `WB24`):**
  - Consumes versioned REST endpoints (`POST /runs`, scope-bound keyset `GET /runs` with `(createdAtUtc, logicalRunId)` cursors, approvals, connections, schedules, and fleet health) using Backstage `DiscoveryApi` and `FetchApi`.
  - Manages authenticated SSE subscriptions with `Last-Event-ID` reconnect replay, contiguous `(runId, seq)` gap detection, and deterministic `sequence_abandoned` snapshot resync recovery (`WB24`).
- **Run Inspector & Pinned DAG Visualization (`src/components/` — `ADR-010` / `ADR-018` / `WB2` / `WB31`):**
  - Renders memoized `graphIR` DAG topology from the run's pinned `DefinitionManifest` separately from high-frequency per-occurrence execution overlays (`pending`, `running`, `completed`, `failed`, `failed_but_handled`, `skipped`, `compensating`, `retrying`, `awaiting_approval`, `awaiting_reauth`).
  - Explicitly distinguishes all five required UI states (`loading`, `error`, `empty`, `not_found`, `forbidden`), displays `dispatch_outcome_unknown` confirmation banners (`WB33`), renders middleware extension badges (`ExtensionManifestEntry`), and surfaces config-gated OpenTelemetry `traceId` deep-links with graceful fallback (`ADR-003`).
- **Human-in-the-Loop Approval, Clarification & Re-Consent Surfaces (`ADR-007` / `ADR-021` / `WB35`):**
  - Renders `ApprovalRequest` staged previews, clarification prompts, connected-account management, and authoritative OAuth `AWAITING_REAUTH` reconnection cards (`3.6.PL-20`). Reauthorization resumes only with validated connection/consent metadata and never receives OAuth code, state, verifier, or token material.
- **FinOps, Goals, Feedback & Operator Fleet Views (`ADR-009` / `ADR-012` / `ADR-013` / `ADR-016` / `ADR-020`):**
  - Displays tenant-scoped token/spend summaries (`UNKNOWN` usage badges preserved), opt-in goal reconciliation timelines, developer trust feedback widgets, voice session controls (`ADR-016`), and operator fleet drainage/retention controls (`3.6.PL-09.1`).

## Boundary Rules

Per `ADR-019`, `ADR-020`, and `3.7.PL-17`:

- **Wire-Contract Isolation:** Consumes typed HTTP/SSE wire contracts and shared DTO schemas from `@ai-crew-suite/workflow-core` (Zone A) ONLY.
- **Prohibited Dependencies:** Must **never** import `@ai-crew-suite/plugin-platform-backend`, `@ai-crew-suite/storage-postgres`, `@ai-crew-suite/capability-adapter`, `@temporalio/*`, or Zone D composition roots (`apps/*`).
- **Scope Discipline (`RELEASE-SCOPE.md`):** Excludes deferred template/marketplace publishing UI (`DF-07` / `3.6.PL-17`) and first-party Slack/Teams bot UI (`DF-19`).

## Related Specifications

- **Master Plan:** `docs/implementation/00-IMPLEMENTATION-PLAN.md` (§1, Layer 1, Workstream `W06`)
- **Workstream Plan:** `docs/implementation/06-backstage-control-plane.md`
- **Requirements:** `docs/requirements/06-backstage-control-plane.md` (`REQ-600`-`REQ-641`)
- **ADRs & RFCs:** `ADR-003`, `ADR-007`, `ADR-009`, `ADR-010`, `ADR-012`, `ADR-013`, `ADR-016`, `ADR-018`, `ADR-019`, `ADR-020`, `ADR-021`; `RFC-006`, `RFC-007`, `RFC-008`, `RFC-200`, `RFC-201`, `RFC-400`
