# `@ai-crew-suite/plugin-prompt-context-backend`

Backstage New Backend System plugin (`pluginId`: 'prompt-context') for authenticated, budget-enforced prompt-context assembly.

It resolves and assembles read-only context from host Backstage plugins (catalog, techdocs, and kubernetes), enforces per-source and per-turn character budgets, scrubs secrets and PII via RedactionEngine, verifies run ownership, and records durable source provenance in PostgreSQL.

## Installation & Registration

Add the plugin to your Backstage backend package (packages/backend):

```bash
yarn --cwd packages/backend add @ai-crew-suite/plugin-prompt-context-backend
```

Register it in packages/backend/src/index.ts:

```typescript
import { createBackend } from '@backstage/backend-defaults';

const backend = createBackend();

// ...existing Backstage plugins (auth, permissions, catalog, techdocs, kubernetes, etc.)
backend.add(import('@ai-crew-suite/plugin-prompt-context-backend'));

backend.start();
```

## Configuration

Add the optional aiCrewSuite.promptContext block to your `app-config.yaml`:

```yaml
aiCrewSuite:
  promptContext:
    # Optional allowlist of enabled Backstage context source handlers.
    # Supported values: 'catalog', 'techdocs', 'kubernetes'
    # When omitted, all registered source handlers are enabled.
    enabledSources:
      - catalog
      - techdocs
      - kubernetes
    # Optional read-through projection cache TTL in seconds.
    # Defaults to 120 seconds; set to 0 to disable caching.
    cacheTtlSeconds: 120
```

Positive, redacted Catalog, TechDocs, and Kubernetes projections are cached using Backstage's
configured `backend.cache` store. Cached entries are isolated by tenant,
verified principal, source kind, source ID, and source revision. Unavailable
sources and cache failures are never persisted; cache failures fall back to
loading the source directly.

## Kubernetes Projection

Kubernetes sources first resolve the referenced Catalog entity on behalf of the
caller. If the Catalog entity is hidden or absent, the loader does not contact
the Kubernetes plugin. Visible entities are queried through Backstage's
read-only `POST /services/:serviceId` endpoint with an on-behalf-of plugin token.

The response is bounded to 512 KiB and reduced to operational summaries by
cluster:

- deployments, statefulsets, and daemonsets with desired/ready replica counts
  and conditions;
- pods with phase, readiness, container restart counts, and waiting/terminated
  reasons;
- services and ingresses with ports, types, and hosts; and
- recent warning/error events with reason, message, count, and timestamp.

The projection never includes raw Secret payloads, ConfigMap data, environment
variable values, or `managedFields`. It is passed through `RedactionEngine`
using `STRICT_REDACT` before it is cached or returned.

## Handling Optional Backstage Plugins

In Backstage installations where optional plugins (such as `techdocs` or
`kubernetes`) return `404`/`405`, are not mounted, or are disabled in
`enabledSources`:

- **Optional sources (`required: false`):** Degrade gracefully. The assembler records an omission with reason `plugin_not_installed` and returns `degradation: 'partial_degraded'` so workflow runs can continue.
- **Required sources (`required: true`):** Fail closed with an explicit dependency error rather than assembling incomplete evidence.

## HTTP API

All endpoints are mounted under `/api/prompt-context` and authenticate callers via Backstage `httpAuth` (accepting both end-user tokens and internal service credentials) and `PermissionsService`:

| Method & Path                            | Purpose                                                      |
| ---------------------------------------- | ------------------------------------------------------------ |
| **`POST /runs/:runId/context/assemble`** | Resolves requested Backstage entities/docs on behalf of the caller, applies slice ranges and character budgets, redacts output, records `run_source_provenance` transitions, and returns an `AssembledPromptContext` payload. |
| **`GET /mentions/resolve`**              | Resolves a Backstage entity, documentation, or Kubernetes reference (`catalog`, `techdocs`, or `kubernetes`) into a redacted `MentionResult` after checking source availability without leaking inaccessible resource existence. |

Out-of-process execution workers (`@ai-crew-suite/execution-worker`) call `POST /api/prompt-context/runs/:runId/context/assemble` over HTTP rather than querying Backstage plugins directly, ensuring consistent authorization, entity projection formatting, redaction, and provenance tracking.

## Architectural Boundaries

- **Isomorphic Frontend Boundary:** Browser frontends must import types, DTOs, and permission definitions exclusively from `@ai-crew-suite/plugin-prompt-context-common`. Never import `@ai-crew-suite/plugin-prompt-context-backend` into browser bundles.
- **Read-Only Context vs. Action Tools:** This plugin handles deterministic, read-only prompt-context assembly from host Backstage plugins. Model-initiated mutations (such as executing Scaffolder templates or updating Catalog metadata) and external integrations are governed separately through `CapabilityGateway`.
- **Server-Only Dependencies:** Backstage plugin discovery, on-behalf-of token exchange, HTTP retrieval, and PostgreSQL provenance persistence remain encapsulated behind this backend plugin boundary.
